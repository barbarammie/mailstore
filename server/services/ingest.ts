import { and, eq, sql } from 'drizzle-orm'
import type { Db } from '../db/client'
import { attachments, messageLabels, messages } from '../db/schema'
import type { BlobStore } from './blobs'
import { summarize } from './parse'
import { deriveState, statusFromLabels } from './trash'

export interface IncomingMessage {
  gmailId: string
  threadId: string | null
  labelIds: string[]
  internalDate: number
  snippet: string
  sizeEstimate: number
  raw: Buffer
}

/** Replaces the Gmail labels of a message. */
export function setLabels(db: Db, messageId: number, labelIds: readonly string[]) {
  db.delete(messageLabels).where(eq(messageLabels.messageId, messageId)).run()
  const unique = [...new Set(labelIds)]
  if (unique.length) db.insert(messageLabels).values(unique.map(labelId => ({ messageId, labelId }))).run()
}

export function findMessageId(db: Db, accountId: number, gmailId: string): number | undefined {
  return db.select({ id: messages.id }).from(messages)
    .where(and(eq(messages.accountId, accountId), eq(messages.gmailId, gmailId)))
    .get()?.id
}

/**
 * Stores a message fetched from Gmail: raw blob on disk, metadata, labels, attachments and
 * full-text index in one transaction. Returns false when the message was already archived.
 */
export async function ingestMessage(db: Db, blobs: BlobStore, accountId: number, msg: IncomingMessage, now = Date.now()): Promise<boolean> {
  if (findMessageId(db, accountId, msg.gmailId)) return false

  const parsed = await summarize(msg.raw)
  const blobHash = blobs.put(msg.raw)
  const gmailStatus = statusFromLabels(msg.labelIds)
  const state = deriveState(gmailStatus, null)
  const recipients = [...parsed.to, ...parsed.cc].map(a => `${a.name} ${a.address}`).join(' ')

  return db.transaction((tx) => {
    // Re-check inside the transaction: another sync may have stored it meanwhile
    if (findMessageId(tx as unknown as Db, accountId, msg.gmailId)) return false
    const row = tx.insert(messages).values({
      accountId,
      gmailId: msg.gmailId,
      threadId: msg.threadId,
      messageIdHeader: parsed.messageId,
      subject: parsed.subject,
      fromName: parsed.from.name,
      fromAddress: parsed.from.address,
      toJson: JSON.stringify(parsed.to),
      ccJson: JSON.stringify(parsed.cc),
      date: parsed.date ?? msg.internalDate,
      internalDate: msg.internalDate,
      // IMAP imports have no Gmail snippet: derive one from the body
      snippet: msg.snippet || parsed.text.replace(/\s+/g, ' ').trim().slice(0, 200),
      size: msg.sizeEstimate || msg.raw.length,
      hasAttachments: parsed.attachments.some(a => !a.inline),
      blobHash,
      gmailStatus,
      state,
      trashedAt: state === 'trashed' ? now : null,
      firstSeenAt: now,
      updatedAt: now,
    }).returning({ id: messages.id }).get()

    const labelIds = [...new Set(msg.labelIds)]
    if (labelIds.length) tx.insert(messageLabels).values(labelIds.map(labelId => ({ messageId: row.id, labelId }))).run()
    if (parsed.attachments.length) {
      tx.insert(attachments).values(parsed.attachments.map(a => ({ messageId: row.id, ...a }))).run()
    }
    tx.run(sql`insert into messages_fts (rowid, subject, sender, recipients, body)
      values (${row.id}, ${parsed.subject}, ${`${parsed.from.name} ${parsed.from.address}`}, ${recipients}, ${parsed.text})`)
    return true
  })
}
