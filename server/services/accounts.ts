import { desc, eq, sql } from 'drizzle-orm'
import type { Db } from '../db/client'
import { accounts, messages, syncRuns } from '../db/schema'
import type { BlobStore } from './blobs'
import { purge } from './trash'

/** Adds a Gmail account, or replaces the token of an existing one (re-authorization). */
export function upsertAccount(db: Db, email: string, refreshTokenEnc: string) {
  return db.insert(accounts).values({ email: email.toLowerCase(), refreshTokenEnc })
    .onConflictDoUpdate({ target: accounts.email, set: { refreshTokenEnc, lastError: null } })
    .returning().get()
}

export function listAccounts(db: Db, isRunning: (id: number) => boolean) {
  const counts = db.select({
    accountId: messages.accountId,
    active: sql<number>`sum(${messages.state} = 'active')`,
    inGmailTrash: sql<number>`sum(${messages.state} = 'trashed' and ${messages.gmailStatus} = 'trash' and ${messages.removedAt} is null)`,
    gone: sql<number>`sum(${messages.state} = 'trashed' and ${messages.gmailStatus} = 'gone' and ${messages.removedAt} is null)`,
    removed: sql<number>`sum(${messages.removedAt} is not null)`,
    size: sql<number>`sum(${messages.size})`,
  }).from(messages).groupBy(messages.accountId).all()
  const byAccount = new Map(counts.map(c => [c.accountId, c]))

  return db.select().from(accounts).orderBy(accounts.email).all().map((a) => {
    const c = byAccount.get(a.id)
    return {
      id: a.id,
      email: a.email,
      syncEnabled: a.syncEnabled,
      lastSyncAt: a.lastSyncAt,
      lastReconcileAt: a.lastReconcileAt,
      lastError: a.lastError,
      initialSyncDone: !!a.historyId,
      hasAppPassword: !!a.imapPasswordEnc,
      running: isRunning(a.id),
      counts: { active: c?.active ?? 0, inGmailTrash: c?.inGmailTrash ?? 0, gone: c?.gone ?? 0, removed: c?.removed ?? 0, size: c?.size ?? 0 },
      lastRun: db.select().from(syncRuns).where(eq(syncRuns.accountId, a.id)).orderBy(desc(syncRuns.id)).limit(1).get() ?? null,
    }
  })
}

export type AccountSummary = ReturnType<typeof listAccounts>[number]

export function accountRuns(db: Db, accountId: number, limit = 20) {
  return db.select().from(syncRuns).where(eq(syncRuns.accountId, accountId)).orderBy(desc(syncRuns.id)).limit(limit).all()
}

/** Removes an account and its whole archive (messages and blobs). */
export function deleteAccount(db: Db, blobs: BlobStore, accountId: number) {
  const ids = db.select({ id: messages.id }).from(messages).where(eq(messages.accountId, accountId)).all().map(r => r.id)
  purge(db, blobs, ids)
  return db.delete(accounts).where(eq(accounts.id, accountId)).run().changes
}
