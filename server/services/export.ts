import { Readable } from 'node:stream'
import { desc, inArray } from 'drizzle-orm'
import type { Db } from '../db/client'
import { messages } from '../db/schema'
import type { BlobStore } from './blobs'
import { listMessages, type ListQuery } from './query'

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** asctime-style UTC date used in mbox "From " lines: `Tue Sep  1 10:00:00 2026` */
export function asctime(ms: number): string {
  const d = new Date(ms)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${DAYS[d.getUTCDay()]} ${MONTHS[d.getUTCMonth()]} ${String(d.getUTCDate()).padStart(2, ' ')} `
    + `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())} ${d.getUTCFullYear()}`
}

/**
 * One mboxrd entry: "From " separator line, the message with every line matching /^>*From /
 * quoted with an extra ">", and a trailing blank line. Bytes are preserved (latin1 round-trip).
 */
export function mboxEntry(raw: Buffer, sender: string, date: number): Buffer {
  let body = raw.toString('latin1').replace(/^(>*From )/gm, '>$1')
  if (!body.endsWith('\n')) body += '\n'
  const envelope = (sender || 'MAILER-DAEMON').replace(/\s+/g, '')
  return Buffer.from(`From ${envelope} ${asctime(date)}\n${body}\n`, 'latin1')
}

/** Streams all messages matching a list query as one mbox file, newest first. */
export function mboxStream(db: Db, blobs: BlobStore, query: Omit<ListQuery, 'cursor' | 'limit'>): Readable {
  async function* generate() {
    let cursor: string | undefined
    do {
      const page = listMessages(db, { ...query, cursor, limit: 200 })
      for (const m of page.items) {
        try {
          yield mboxEntry(blobs.get(m.blobHash), m.fromAddress, m.internalDate)
        }
        catch (err) {
          console.error(`[export] message ${m.id} skipped:`, (err as Error).message)
        }
      }
      cursor = page.nextCursor ?? undefined
    } while (cursor)
  }
  return Readable.from(generate())
}

/** Streams specific messages (a selection) as one mbox file, newest first. */
export function mboxStreamForIds(db: Db, blobs: BlobStore, ids: number[]): Readable {
  async function* generate() {
    for (let i = 0; i < ids.length; i += 200) {
      const rows = db.select({ id: messages.id, blobHash: messages.blobHash, fromAddress: messages.fromAddress, internalDate: messages.internalDate })
        .from(messages).where(inArray(messages.id, ids.slice(i, i + 200)))
        .orderBy(desc(messages.internalDate), desc(messages.id)).all()
      for (const m of rows) {
        try {
          yield mboxEntry(blobs.get(m.blobHash), m.fromAddress, m.internalDate)
        }
        catch (err) {
          console.error(`[export] message ${m.id} skipped:`, (err as Error).message)
        }
      }
    }
  }
  return Readable.from(generate())
}
