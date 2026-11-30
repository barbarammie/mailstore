import { and, desc, eq } from 'drizzle-orm'
import type { Db } from '../db/client'
import { accounts, syncRuns } from '../db/schema'
import type { BlobStore } from '../services/blobs'
import { emptyStats, incrementalSync, initialSync, reconcile, type SyncContext, type SyncStats } from './engine'
import { importViaImap, type ImapSource } from './imap'
import { HistoryExpiredError, type MailProvider } from './provider'

export type SyncMode = 'auto' | 'full' | 'import'
type Account = typeof accounts.$inferSelect

export interface RunnerDeps {
  db: Db
  blobs: BlobStore
  providerFor: (account: Account) => MailProvider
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

export function isRunning(accountId: number) {
  return running.has(accountId)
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
 */
export async function runSync(deps: RunnerDeps, accountId: number, mode: SyncMode, opts: RunOptions = {}): Promise<SyncStats> {
  if (running.has(accountId)) {
    await opts.imap?.close().catch(() => {})
    throw new SyncBusyError()
  }
  running.add(accountId)
  const { db } = deps
  const clock = deps.now ?? Date.now
  let runId: number | undefined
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
    const ctx: SyncContext = { db, blobs: deps.blobs, provider: deps.providerFor(account), accountId, now: clock, onProgress: writeProgress }

    if (kind === 'import') {
      if (!opts.imap) throw new Error('IMAP import needs a connected IMAP source')
      await importViaImap(ctx, opts.imap, stats)
      await opts.imap.close()
      // Second phase: compare with the API (cheap id listings), download leftovers, set cursor
      stats.processed = 0
      await reconcile(ctx, { download: true, refreshLabels: false }, stats)
    }
    else if (kind === 'full') await reconcile(ctx, { download: true, refreshLabels: !!opts.refreshLabels }, stats)
    else if (kind === 'initial') await initialSync(ctx, stats)
    else if (kind === 'reconcile') await reconcile(ctx, { download: true, refreshLabels: false }, stats)
    else {
      try {
        await incrementalSync(ctx, stats)
      }
      catch (err) {
        if (!(err instanceof HistoryExpiredError)) throw err
        kind = 'reconcile'
        await reconcile(ctx, { download: true, refreshLabels: false }, stats)
      }
    }

    writeProgress(stats, true)
    db.update(syncRuns).set({ status: 'ok', finishedAt: clock() }).where(eq(syncRuns.id, id)).run()
    db.update(accounts).set({ lastSyncAt: clock(), lastError: null }).where(eq(accounts.id, accountId)).run()
    return stats
  }
  catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    if (runId) db.update(syncRuns).set({ status: 'error', finishedAt: clock(), error: message }).where(eq(syncRuns.id, runId)).run()
    db.update(accounts).set({ lastError: message }).where(eq(accounts.id, accountId)).run()
    throw err
  }
  finally {
    running.delete(accountId)
    await opts.imap?.close().catch(() => {})
  }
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
      console.error(`[sync] account ${id} failed:`, err instanceof Error ? err.message : err)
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
