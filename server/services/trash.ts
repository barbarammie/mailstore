import { and, eq, inArray, sql } from 'drizzle-orm'
import type { Db } from '../db/client'
import { messages, type GmailStatus } from '../db/schema'
import type { BlobStore } from './blobs'

/**
 * Trash rules (see docs/sync.md):
 * - Gmail status `present` -> local `active`
 * - Gmail status `trash` or `gone` -> local `trashed`
 * - A local restore (restoredAt) pins the message to `active`, whatever Gmail does afterwards.
 * - `gone` is final: Gmail ids are never reused, so nothing moves a message out of `gone`.
 * Nothing here ever deletes a message; only purge() does, on explicit user request.
 */
export function deriveState(status: GmailStatus, restoredAt: number | null): 'active' | 'trashed' {
  if (restoredAt) return 'active'
  return status === 'present' ? 'active' : 'trashed'
}

export function statusFromLabels(labelIds: readonly string[]): GmailStatus {
  return labelIds.includes('TRASH') ? 'trash' : 'present'
}

export type Transition = 'none' | 'trashed' | 'gone' | 'restored'

/** Records what Gmail says about a message and updates its local state. */
export function applyGmailStatus(db: Db, messageId: number, status: GmailStatus, now = Date.now()): Transition {
  const row = db.select({
    gmailStatus: messages.gmailStatus,
    state: messages.state,
    restoredAt: messages.restoredAt,
    trashedAt: messages.trashedAt,
    goneAt: messages.goneAt,
  }).from(messages).where(eq(messages.id, messageId)).get()
  if (!row || row.gmailStatus === 'gone' || row.gmailStatus === status) return 'none'

  const state = deriveState(status, row.restoredAt)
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

/** Moves a message out of the local Trash and keeps it there, regardless of Gmail. */
export function restoreLocally(db: Db, messageIds: number[], now = Date.now()): number {
  if (!messageIds.length) return 0
  return db.update(messages)
    .set({ state: 'active', restoredAt: now, trashedAt: null, updatedAt: now })
    .where(and(inArray(messages.id, messageIds), eq(messages.state, 'trashed')))
    .run().changes
}

/** Permanently deletes messages from the archive, including blobs nothing else references. */
export function purge(db: Db, blobs: BlobStore, messageIds: number[]): number {
  if (!messageIds.length) return 0
  let deleted = 0
  const hashes = new Set<string>()
  // Chunk to stay below SQLite's parameter limit
  for (let i = 0; i < messageIds.length; i += 500) {
    const chunk = messageIds.slice(i, i + 500)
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

/** Ids of trashed messages, optionally limited to one account and/or one Gmail status. */
export function trashedIds(db: Db, opts: { accountId?: number, status?: 'trash' | 'gone' } = {}): number[] {
  const where = [eq(messages.state, 'trashed')]
  if (opts.accountId) where.push(eq(messages.accountId, opts.accountId))
  if (opts.status) where.push(eq(messages.gmailStatus, opts.status))
  return db.select({ id: messages.id }).from(messages).where(and(...where)).all().map(r => r.id)
}
