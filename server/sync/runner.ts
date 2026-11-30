import { and, desc, eq } from 'drizzle-orm'
import type { Db } from '../db/client'
import { accounts, syncRuns } from '../db/schema'
import type { BlobStore } from '../services/blobs'
import { emptyStats, incrementalSync, reconcile, SyncCancelledError, type SyncContext, type SyncStats } from './engine'
import { ImapAuthError, importViaImap, type ImapSource } from './imap'
import { HistoryExpiredError, type MailProvider } from './provider'

export type SyncMode = 'auto' | 'full' | 'import'
type Account = typeof accounts.$inferSelect

export interface RunnerDeps {
  db: Db
  blobs: BlobStore
  providerFor: (account: Account) => MailProvider
  /** Stored IMAP access for an account (not connected yet), or null when none is stored */
  imapFor?: (account: Account) => ImapSource | null
  /** Days between automatic reconciles */
  reconcileDays?: number
  now?: () => number
}

export interface RunOptions {
  /** Full sync only: re-read labels of every archived message */
  refreshLabels?: boolean
  /** Import only: connected IMAP source; closed when the run ends */
  imap?: ImapSource
}

const running = new Set<number>()
const controllers = new Map<number, AbortController>()

export function isRunning(accountId: number) {
  return running.has(accountId)
}

/**
 * Stops the running sync of an account. It ends after the requests in flight; everything
 * stored so far is kept, and the next run continues where this one stopped.
 */
export function stopSync(accountId: number): boolean {
  const controller = controllers.get(accountId)
  if (!controller || controller.signal.aborted) return false
  controller.abort(new SyncCancelledError())
  return true
}

export class SyncBusyError extends Error {
  constructor() {
    super('A sync for this account is already running')
  }
}

/**
 * Runs one sync for an account and records it in sync_runs.
 * - auto: initial sync when there is no cursor yet, a reconcile when the last one is older than
 *   `reconcileDays` or Gmail's history expired, otherwise an incremental sync.
 * - full: reconcile + download everything missing (+ optional label refresh).
 * - import: fast download over IMAP, then a reconcile through the API to pick up the rest and
 *   set the history cursor.
 *
 * When an app password is stored for the account, every run that compares complete id lists
 * (initial, reconcile, full) downloads over IMAP first. A rejected stored password is removed
 * and the run continues through the API.
 */
export async function runSync(deps: RunnerDeps, accountId: number, mode: SyncMode, opts: RunOptions = {}): Promise<SyncStats> {
  if (running.has(accountId)) {
    await opts.imap?.close().catch(() => {})
    throw new SyncBusyError()
  }
  running.add(accountId)
  const controller = new AbortController()
  controllers.set(accountId, controller)
  const { db } = deps
  const clock = deps.now ?? Date.now
  let runId: number | undefined
  let imap = opts.imap
  try {
    const account = db.select().from(accounts).where(eq(accounts.id, accountId)).get()
    if (!account) throw new Error(`Account ${accountId} not found`)

    const reconcileDue = !account.lastReconcileAt
      || clock() - account.lastReconcileAt > (deps.reconcileDays ?? 7) * 86_400_000
    let kind: typeof syncRuns.$inferInsert['kind'] = mode === 'full'
      ? 'full'
      : mode === 'import' ? 'import' : !account.historyId ? 'initial' : reconcileDue ? 'reconcile' : 'incremental'

    runId = db.insert(syncRuns).values({ accountId, kind, startedAt: clock() }).returning({ id: syncRuns.id }).get().id
    const id = runId

    // Persist progress at most once a second so the UI can poll it, and log it once a minute
    let lastWrite = 0
    let lastLog = clock()
    const writeProgress = (s: SyncStats, force = false) => {
      if (!force && clock() - lastWrite < 1000) return
      lastWrite = clock()
      if (clock() - lastLog >= 60_000) {
        lastLog = clock()
        console.info(`[sync] ${account.email} ${kind}: ${s.processed}${s.total ? `/${s.total}` : ''} processed, ${s.added} new`)
      }
      db.update(syncRuns).set({ kind, processed: s.processed, total: s.total, added: s.added, trashed: s.trashed, gone: s.gone, restored: s.restored })
        .where(eq(syncRuns.id, id)).run()
    }

    const stats = emptyStats()
    const ctx: SyncContext = { db, blobs: deps.blobs, provider: deps.providerFor(account), accountId, now: clock, onProgress: writeProgress, signal: controller.signal }

    // Connects the stored app password, if any; falls back to the API when that fails
    let notice: string | null = null
    const useStoredImap = async () => {
      if (imap || !deps.imapFor) return
      const source = deps.imapFor(account)
      if (!source) return
      try {
        await source.connect?.()
        imap = source
      }
      catch (err) {
        await source.close().catch(() => {})
        if (err instanceof ImapAuthError) {
          db.update(accounts).set({ imapPasswordEnc: null }).where(eq(accounts.id, accountId)).run()
          notice = 'Gmail rejected the stored app password, so it was removed; downloaded through the API instead'
        }
        else {
          notice = `IMAP was not available (${(err as Error).message}); downloaded through the API instead`
        }
        console.warn(`[sync] ${account.email}: ${notice}`)
      }
    }
    // IMAP download first (when available), then the API comparison that sets the cursor
    const compare = async (refreshLabels: boolean) => {
      if (imap) {
        try {
          await importViaImap(ctx, imap, stats)
        }
        catch (err) {
          // A Fast import the user started reports the problem (e.g. Gmail's daily limit);
          // an automatic run keeps what IMAP delivered and continues through the API
          if (kind === 'import' || err instanceof SyncCancelledError) throw err
          notice = `IMAP stopped (${(err as Error).message}); continued through the API`
          console.warn(`[sync] ${account.email}: ${notice}`)
        }
        await imap.close().catch(() => {})
        stats.processed = 0
      }
      await reconcile(ctx, { download: true, refreshLabels }, stats)
    }

    if (kind === 'import' && !imap) throw new Error('IMAP import needs a connected IMAP source')
    if (kind === 'incremental') {
      try {
        await incrementalSync(ctx, stats)
      }
      catch (err) {
        if (!(err instanceof HistoryExpiredError)) throw err
        kind = 'reconcile'
        await useStoredImap()
        await compare(false)
      }
    }
    else {
      await useStoredImap()
      await compare(kind === 'full' && !!opts.refreshLabels)
    }

    writeProgress(stats, true)
    db.update(syncRuns).set({ status: 'ok', finishedAt: clock(), error: notice }).where(eq(syncRuns.id, id)).run()
    db.update(accounts).set({ lastSyncAt: clock(), lastError: null }).where(eq(accounts.id, accountId)).run()
    return stats
  }
  catch (err) {
    if (err instanceof SyncCancelledError) {
      // Not an error: everything stored so far is kept and the next run continues from there
      if (runId) db.update(syncRuns).set({ status: 'cancelled', finishedAt: clock(), error: 'Stopped' }).where(eq(syncRuns.id, runId)).run()
      throw err
    }
    const message = err instanceof Error ? err.message : String(err)
    if (runId) db.update(syncRuns).set({ status: 'error', finishedAt: clock(), error: message }).where(eq(syncRuns.id, runId)).run()
    db.update(accounts).set({ lastError: message }).where(eq(accounts.id, accountId)).run()
    throw err
  }
  finally {
    running.delete(accountId)
    controllers.delete(accountId)
    await imap?.close().catch(() => {})
  }
}

/** Logs how a background run ended badly: stopped by the user, or failed. */
export function logRunEnd(label: string, accountId: number, err: unknown) {
  if (err instanceof SyncCancelledError) console.info(`[${label}] account ${accountId} stopped`)
  else console.error(`[${label}] account ${accountId} failed:`, err instanceof Error ? err.message : err)
}

/** Syncs every enabled account one after another; errors are recorded per account. */
export async function syncAll(deps: RunnerDeps) {
  const list = deps.db.select({ id: accounts.id }).from(accounts).where(eq(accounts.syncEnabled, true)).all()
  for (const { id } of list) {
    if (running.has(id)) continue
    try {
      await runSync(deps, id, 'auto')
    }
    catch (err) {
      logRunEnd('sync', id, err)
    }
  }
}

/** Runs left in 'running' by a crash or restart are closed as interrupted. */
export function closeInterruptedRuns(db: Db) {
  db.update(syncRuns).set({ status: 'error', error: 'Interrupted (server restarted)', finishedAt: Date.now() })
    .where(eq(syncRuns.status, 'running')).run()
}

export function latestRun(db: Db, accountId: number) {
  return db.select().from(syncRuns).where(and(eq(syncRuns.accountId, accountId))).orderBy(desc(syncRuns.id)).limit(1).get()
}
