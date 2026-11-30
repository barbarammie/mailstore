import { eq } from 'drizzle-orm'
import type { Db } from '../db/client'
import { accounts, labels, messageLabels, messages } from '../db/schema'
import type { BlobStore } from '../services/blobs'
import { findMessageId, ingestMessage, setLabels } from '../services/ingest'
import { applyGmailStatus, statusFromLabels, type Transition } from '../services/trash'
import { mapLimit } from './limit'
import { isSkipped, type MailProvider } from './provider'

export interface SyncContext {
  db: Db
  blobs: BlobStore
  provider: MailProvider
  accountId: number
  now?: () => number
  /** Parallel Gmail requests; ~10 stays well within the per-user quota */
  concurrency?: number
  onProgress?: (stats: SyncStats) => void
  /** Aborted when the user stops the sync; checked before every request */
  signal?: AbortSignal
}

/** Thrown (as the abort reason) when the user stops a running sync */
export class SyncCancelledError extends Error {
  constructor() {
    super('Stopped')
  }
}

export interface SyncStats {
  processed: number
  total: number | null
  added: number
  trashed: number
  gone: number
  restored: number
}

export function emptyStats(): SyncStats {
  return { processed: 0, total: null, added: 0, trashed: 0, gone: 0, restored: 0 }
}

function count(stats: SyncStats, t: Transition) {
  if (t !== 'none') stats[t]++
}

const now = (ctx: SyncContext) => (ctx.now ?? Date.now)()

/** Mirrors the account's Gmail labels (names, colors) locally. */
export async function syncLabels(ctx: SyncContext) {
  const remote = await ctx.provider.listLabels()
  ctx.db.transaction((tx) => {
    for (const l of remote) {
      tx.insert(labels)
        .values({ accountId: ctx.accountId, gmailId: l.id, name: l.name, type: l.type, color: l.color })
        .onConflictDoUpdate({ target: [labels.accountId, labels.gmailId], set: { name: l.name, type: l.type, color: l.color } })
        .run()
    }
  })
}

function localIndex(ctx: SyncContext) {
  const rows = ctx.db.select({ id: messages.id, gmailId: messages.gmailId, gmailStatus: messages.gmailStatus })
    .from(messages).where(eq(messages.accountId, ctx.accountId)).all()
  return new Map(rows.map(r => [r.gmailId, r]))
}

/** Fetches and stores messages by Gmail id; ids that vanished or are drafts/spam are skipped. */
async function download(ctx: SyncContext, ids: string[], stats: SyncStats) {
  await mapLimit(ids, ctx.concurrency ?? 10, async (id) => {
    ctx.signal?.throwIfAborted()
    const msg = await ctx.provider.getMessage(id)
    if (msg && !isSkipped(msg.labelIds)) {
      if (await ingestMessage(ctx.db, ctx.blobs, ctx.accountId, { ...msg, gmailId: msg.id }, now(ctx))) stats.added++
    }
    stats.processed++
    ctx.onProgress?.(stats)
  })
}

function saveCursor(ctx: SyncContext, historyId: string, reconciled: boolean) {
  ctx.db.update(accounts)
    .set({ historyId, ...(reconciled ? { lastReconcileAt: now(ctx) } : {}) })
    .where(eq(accounts.id, ctx.accountId)).run()
}

export interface ReconcileOptions {
  /** Download Gmail messages that are not archived yet (true for initial and full sync) */
  download: boolean
  /** Re-read the labels of every archived message (slow: one request per message) */
  refreshLabels: boolean
}

/**
 * Compares the complete list of Gmail ids with the archive:
 * - archived but missing from Gmail -> gone (local Trash, kept)
 * - in Gmail's Trash -> trash; out of Gmail's Trash again -> present
 * - optionally downloads what is missing locally and refreshes labels.
 * Ends by moving the history cursor to "now", so incremental sync continues from here.
 */
export async function reconcile(ctx: SyncContext, opts: ReconcileOptions, stats = emptyStats()): Promise<SyncStats> {
  // Take the cursor first: changes made while listing are replayed by the next incremental sync.
  const { historyId } = await ctx.provider.getProfile()
  await syncLabels(ctx)

  const [all, trash, spam, drafts] = await Promise.all([
    ctx.provider.listIds({ signal: ctx.signal }),
    ctx.provider.listIds({ labelId: 'TRASH', signal: ctx.signal }),
    ctx.provider.listIds({ labelId: 'SPAM', signal: ctx.signal }),
    ctx.provider.listIds({ labelId: 'DRAFT', signal: ctx.signal }),
  ])
  const allSet = new Set(all)
  const trashSet = new Set(trash)
  const local = localIndex(ctx)

  const tracked = [...local.values()].filter(r => r.gmailStatus !== 'gone')
  if (allSet.size === 0 && tracked.length > 0) {
    // An empty listing is far more likely an API problem than a mailbox emptied in one go
    throw new Error('Gmail returned no messages at all; refusing to mark the whole archive as deleted')
  }

  const skipped = new Set([...spam, ...drafts])
  const missing = opts.download ? all.filter(id => !local.has(id) && !skipped.has(id)) : []
  const relabel = opts.refreshLabels ? tracked.filter(r => allSet.has(r.gmailId)) : []
  ctx.signal?.throwIfAborted()
  stats.total = tracked.length + missing.length + relabel.length
  ctx.onProgress?.(stats)

  const t = now(ctx)
  ctx.db.transaction((tx) => {
    for (const row of tracked) {
      const status = !allSet.has(row.gmailId) ? 'gone' : trashSet.has(row.gmailId) ? 'trash' : 'present'
      count(stats, applyGmailStatus(tx as unknown as Db, row.id, status, t))
      stats.processed++
    }
  })
  ctx.onProgress?.(stats)

  await mapLimit(relabel, ctx.concurrency ?? 10, async (row) => {
    ctx.signal?.throwIfAborted()
    const labelIds = await ctx.provider.getLabelIds(row.gmailId)
    if (labelIds) setLabels(ctx.db, row.id, labelIds)
    else count(stats, applyGmailStatus(ctx.db, row.id, 'gone', now(ctx)))
    stats.processed++
    ctx.onProgress?.(stats)
  })

  await download(ctx, missing, stats)
  saveCursor(ctx, historyId, true)
  return stats
}

/** First sync of an account: a reconcile that downloads everything. Safe to resume. */
export function initialSync(ctx: SyncContext, stats = emptyStats()) {
  return reconcile(ctx, { download: true, refreshLabels: false }, stats)
}

interface Pending {
  labels: Set<string> | null
  deleted: boolean
}

/**
 * Applies Gmail's change history since the stored cursor. Throws HistoryExpiredError when the
 * cursor is too old (Gmail keeps roughly a week), in which case the caller reconciles instead.
 */
export async function incrementalSync(ctx: SyncContext, stats = emptyStats()): Promise<SyncStats> {
  const account = ctx.db.select().from(accounts).where(eq(accounts.id, ctx.accountId)).get()
  if (!account?.historyId) throw new Error('Account has no history cursor yet; run an initial sync first')

  const { events, historyId } = await ctx.provider.history(account.historyId)
  if (events.some(e => e.type !== 'deleted' && e.labelIds.length)) await syncLabels(ctx)

  // Fold the events into the final known state per message, in order
  const pending = new Map<string, Pending>()
  const localLabels = (gmailId: string): Set<string> | null => {
    const id = findMessageId(ctx.db, ctx.accountId, gmailId)
    if (!id) return null
    return new Set(ctx.db.select({ l: messageLabels.labelId }).from(messageLabels).where(eq(messageLabels.messageId, id)).all().map(r => r.l))
  }
  for (const e of events) {
    let p = pending.get(e.id)
    if (!p) {
      p = { labels: e.type === 'added' ? null : localLabels(e.id), deleted: false }
      pending.set(e.id, p)
    }
    if (e.type === 'added') {
      p.labels = new Set(e.labelIds)
      p.deleted = false
    }
    else if (e.type === 'deleted') {
      p.deleted = true
    }
    else if (p.labels) {
      for (const l of e.labelIds) {
        if (e.type === 'labelsAdded') p.labels.add(l)
        else p.labels.delete(l)
      }
    }
  }

  stats.total = pending.size
  const toFetch: string[] = []
  const t = now(ctx)
  for (const [gmailId, p] of pending) {
    const id = findMessageId(ctx.db, ctx.accountId, gmailId)
    if (id) {
      if (p.deleted) {
        count(stats, applyGmailStatus(ctx.db, id, 'gone', t))
      }
      else if (p.labels) {
        setLabels(ctx.db, id, [...p.labels])
        count(stats, applyGmailStatus(ctx.db, id, statusFromLabels([...p.labels]), t))
      }
      stats.processed++
    }
    else if (p.deleted || (p.labels && isSkipped([...p.labels]))) {
      stats.processed++
    }
    else {
      // New message, or one we never had (e.g. moved out of spam): fetch it
      toFetch.push(gmailId)
    }
  }
  ctx.onProgress?.(stats)

  await download(ctx, toFetch, stats)
  saveCursor(ctx, historyId, false)
  return stats
}
