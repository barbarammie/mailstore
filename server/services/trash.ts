import { and, eq, inArray, isNotNull, isNull, sql, type SQL } from 'drizzle-orm'
import type { Db } from '../db/client'
import { messages, type GmailStatus } from '../db/schema'
import type { BlobStore } from './blobs'

/**
 * Trash rules (see docs/sync.md):
 * - Gmail status `present` -> local `active`
 * - Gmail status `trash` or `gone` -> local `trashed`
 * - A local restore (restoredAt) pins the message to `active`, whatever Gmail does afterwards.
 * - A local removal (removedAt, "Removed by you") pins it to `trashed`, whatever Gmail does.
 * - `gone` is final: Gmail ids are never reused, so nothing moves a message out of `gone`.
 * Nothing here ever deletes a message; only purge() does, on explicit user request.
 * None of this changes anything in Gmail.
 */
export function deriveState(status: GmailStatus, restoredAt: number | null, removedAt: number | null = null): 'active' | 'trashed' {
  if (removedAt) return 'trashed'
  if (restoredAt) return 'active'
  return status === 'present' ? 'active' : 'trashed'
}

export function statusFromLabels(labelIds: readonly string[]): GmailStatus {
  return labelIds.includes('TRASH') ? 'trash' : 'present'
}

/** The three parts of the local Trash */
export const TRASH_KINDS = ['trash', 'gone', 'removed'] as const
export type TrashKind = typeof TRASH_KINDS[number]

/**
 * Condition for one part of the Trash. A message removed locally always counts as "removed",
 * even when Gmail also trashed or deleted it.
 */
export function trashKindWhere(kind: TrashKind): SQL {
  if (kind === 'removed') return isNotNull(messages.removedAt)
  return and(eq(messages.gmailStatus, kind), isNull(messages.removedAt))!
}

export type Transition = 'none' | 'trashed' | 'gone' | 'restored'

/** Records what Gmail says about a message and updates its local state. */
export function applyGmailStatus(db: Db, messageId: number, status: GmailStatus, now = Date.now()): Transition {
  const row = db.select({
    gmailStatus: messages.gmailStatus,
    state: messages.state,
    restoredAt: messages.restoredAt,
    removedAt: messages.removedAt,
    trashedAt: messages.trashedAt,
    goneAt: messages.goneAt,
  }).from(messages).where(eq(messages.id, messageId)).get()
  if (!row || row.gmailStatus === 'gone' || row.gmailStatus === status) return 'none'

  const state = deriveState(status, row.restoredAt, row.removedAt)
  db.update(messages).set({
    gmailStatus: status,
    state,
    goneAt: status === 'gone' ? (row.goneAt ?? now) : row.goneAt,
    trashedAt: state === 'trashed' ? (row.trashedAt ?? now) : null,
    updatedAt: now,
  }).where(eq(messages.id, messageId)).run()

  if (status === 'gone') return 'gone'
  if (state === 'trashed' && row.state === 'active') return 'trashed'
  if (state === 'active' && row.state === 'trashed') return 'restored'
  return 'none'
}

function chunks<T>(items: T[], size = 500): T[][] {
  const out: T[][] = []
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size))
  return out
}

/** Moves messages out of the local Trash and keeps them in the archive, regardless of Gmail. */
export function restoreLocally(db: Db, messageIds: number[], now = Date.now()): number {
  let changed = 0
  db.transaction((tx) => {
    for (const chunk of chunks(messageIds)) {
      changed += tx.update(messages)
        .set({ state: 'active', restoredAt: now, removedAt: null, trashedAt: null, updatedAt: now })
        .where(and(inArray(messages.id, chunk), eq(messages.state, 'trashed')))
        .run().changes
    }
  })
  return changed
}

/** Moves archived messages to the local Trash ("Removed by you"). Gmail is not changed. */
export function removeLocally(db: Db, messageIds: number[], now = Date.now()): number {
  let changed = 0
  db.transaction((tx) => {
    for (const chunk of chunks(messageIds)) {
      changed += tx.update(messages)
        .set({ state: 'trashed', removedAt: now, restoredAt: null, trashedAt: now, updatedAt: now })
        .where(and(inArray(messages.id, chunk), eq(messages.state, 'active')))
        .run().changes
    }
  })
  return changed
}

/** Permanently deletes messages from the archive, including blobs nothing else references. */
export function purge(db: Db, blobs: BlobStore, messageIds: number[]): number {
  if (!messageIds.length) return 0
  let deleted = 0
  const hashes = new Set<string>()
  // Chunk to stay below SQLite's parameter limit
  for (const chunk of chunks(messageIds)) {
    db.transaction((tx) => {
      for (const r of tx.select({ hash: messages.blobHash }).from(messages).where(inArray(messages.id, chunk)).all()) hashes.add(r.hash)
      deleted += tx.delete(messages).where(inArray(messages.id, chunk)).run().changes
    })
  }
  for (const hash of hashes) {
    const ref = db.get<{ n: number }>(sql`select count(*) as n from ${messages} where ${messages.blobHash} = ${hash}`)
    if (!ref?.n) blobs.delete(hash)
  }
  return deleted
}

/** Ids of trashed messages, optionally limited to one account and/or one part of the Trash. */
export function trashedIds(db: Db, opts: { accountId?: number, status?: TrashKind } = {}): number[] {
  const where = [eq(messages.state, 'trashed')]
  if (opts.accountId) where.push(eq(messages.accountId, opts.accountId))
  if (opts.status) where.push(trashKindWhere(opts.status))
  return db.select({ id: messages.id }).from(messages).where(and(...where)).all().map(r => r.id)
}
