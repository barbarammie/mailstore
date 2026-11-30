/**
 * Fills a database with a fake mailbox for UI development, using the same in-memory Gmail
 * fake as the tests. The demo account has auto-sync disabled (its token is not real).
 *
 *   pnpm demo:seed [dataDir]     (default ./data-demo; run the app with NUXT_DATA_DIR=./data-demo)
 */
import { join, resolve } from 'node:path'
import { eq } from 'drizzle-orm'
import { createDb, runMigrations } from '../server/db/client'
import { accounts } from '../server/db/schema'
import { BlobStore } from '../server/services/blobs'
import { incrementalSync, initialSync } from '../server/sync/engine'
import { FakeGmail, rawMail } from '../tests/fixtures/fake-provider'

const dir = resolve(process.argv[2] ?? './data-demo')
const db = createDb(join(dir, 'mailstore.db'))
runMigrations(db)
const blobs = new BlobStore(join(dir, 'blobs'))

const email = 'demo@example.com'
db.delete(accounts).where(eq(accounts.email, email)).run()
const accountId = db.insert(accounts).values({ email, refreshTokenEnc: 'demo', syncEnabled: false }).returning().get().id

const gmail = new FakeGmail()
const senders = ['Alice Jansen <alice@example.com>', 'Webshop <orders@shop.example>', 'Newsletter <news@letters.example>', 'Bob de Vries <bob@example.org>']
const subjects = ['Order confirmation', 'Weekly digest', 'Dinner on Friday?', 'Invoice 2026-', 'Photos from the trip', 'Re: project plan']
const day = 86_400_000
for (let i = 0; i < 120; i++) {
  const sent = Math.round(Date.now() - i * day * 1.7)
  const date = new Date(sent).toUTCString()
  const labels = i % 7 === 0 ? ['SENT'] : i % 5 === 0 ? ['INBOX', 'Label_1'] : ['INBOX']
  const html = i % 3 === 0
  gmail.add(`demo${i}`, labels, rawMail({
    subject: `${subjects[i % subjects.length]}${subjects[i % subjects.length]!.endsWith('-') ? i : ''}`,
    from: senders[i % senders.length],
    body: html ? `Hi,\n\nThis is demo message ${i}.\n\nSee https://example.com for details.` : `Plain text demo message ${i}`,
    date,
    attachment: i % 9 === 0 ? `document-${i}.txt` : undefined,
  }), sent)
}

const ctx = { db, blobs, provider: gmail, accountId }
await initialSync(ctx)
// Some trash history: trashed in Gmail, then deleted from Gmail for good
for (const i of [3, 8, 14]) gmail.trash(`demo${i}`)
for (const i of [21, 30]) {
  gmail.trash(`demo${i}`)
  gmail.delete(`demo${i}`)
}
await incrementalSync(ctx)
console.log(`Seeded ${dir}: 120 messages, 3 in Gmail trash, 2 gone from Gmail`)
