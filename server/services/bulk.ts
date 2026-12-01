import { and, eq, inArray } from 'drizzle-orm'
import type { Db } from '../db/client'
import { messages } from '../db/schema'
import type { BlobStore } from './blobs'
import { matchingIds, type ListQuery } from './query'
import { purge, removeLocally, restoreLocally } from './trash'

/**
 * Actions on many messages at once. They only change the local archive, never Gmail:
 * - trash: archived messages move to the local Trash ("Removed by you")
 * - restore: messages in the Trash return to the archive
 * - purge: messages in the Trash are deleted forever (only from the Trash)
 */
export const BULK_ACTIONS = ['trash', 'restore', 'purge'] as const
export type BulkAction = typeof BULK_ACTIONS[number]

/** Either explicit message ids, or everything matching a folder/search ("select all N matching") */
export type Selection
  = | { ids: number[] }
    | { query: Omit<ListQuery, 'cursor' | 'limit'> }

export function resolveSelection(db: Db, selection: Selection): number[] {
  return 'ids' in selection ? [...new Set(selection.ids)] : matchingIds(db, selection.query)
}

/** Of the given ids, those in the given local state */
function inState(db: Db, ids: number[], state: 'active' | 'trashed'): number[] {
  const out: number[] = []
  for (let i = 0; i < ids.length; i += 500) {
    const chunk = ids.slice(i, i + 500)
    for (const r of db.select({ id: messages.id }).from(messages).where(and(inArray(messages.id, chunk), eq(messages.state, state))).all()) out.push(r.id)
  }
  return out
}

/** Applies an action and returns how many messages it changed. */
export function applyBulk(db: Db, blobs: BlobStore, action: BulkAction, ids: number[], now = Date.now()): number {
  switch (action) {
    case 'trash': return removeLocally(db, ids, now)
    case 'restore': return restoreLocally(db, ids, now)
    // Deleting forever is only possible from the Trash, never straight from the archive
    case 'purge': return purge(db, blobs, inState(db, ids, 'trashed'))
  }
}
