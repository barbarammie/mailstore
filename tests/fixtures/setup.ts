import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { eq } from 'drizzle-orm'
import { createDb, runMigrations, type Db } from '../../server/db/client'
import { accounts, messageLabels, messages } from '../../server/db/schema'
import { BlobStore } from '../../server/services/blobs'
import type { RunnerDeps } from '../../server/sync/runner'
import { FakeGmail } from './fake-provider'

export function setup() {
  const db = createDb(':memory:')
  runMigrations(db)
  const blobs = new BlobStore(mkdtempSync(join(tmpdir(), 'mailstore-test-')))
  const gmail = new FakeGmail()
  const accountId = db.insert(accounts).values({ email: 'me@example.com', refreshTokenEnc: 'x' }).returning().get().id
  let clock = 1_800_000_000_000
  const deps: RunnerDeps = { db, blobs, providerFor: () => gmail, now: () => clock }
  return {
    db,
    blobs,
    gmail,
    accountId,
    deps,
    ctx: { db, blobs, provider: gmail, accountId, now: () => clock },
    advance(ms: number) {
      clock += ms
    },
    message: (gmailId: string) => byGmailId(db, gmailId),
  }
}

export function byGmailId(db: Db, gmailId: string) {
  const row = db.select().from(messages).where(eq(messages.gmailId, gmailId)).get()
  if (!row) return undefined
  const labels = db.select({ l: messageLabels.labelId }).from(messageLabels).where(eq(messageLabels.messageId, row.id)).all().map(r => r.l).sort()
  return { ...row, labels }
}
