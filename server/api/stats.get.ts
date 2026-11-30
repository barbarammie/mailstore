import { readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { sql } from 'drizzle-orm'
import { messages } from '../db/schema'

let cache: { at: number, bytes: number, files: number } | undefined

/** Size of the blob directory; walking it is slow on big archives, so cache for 10 minutes */
function blobUsage(root: string) {
  if (cache && Date.now() - cache.at < 600_000) return cache
  let bytes = 0
  let files = 0
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) walk(path)
      else {
        bytes += statSync(path).size
        files++
      }
    }
  }
  walk(root)
  cache = { at: Date.now(), bytes, files }
  return cache
}

export default defineEventHandler(() => {
  const db = useDb()
  const blobs = useBlobs()
  const counts = db.get<{ total: number, active: number, trashed: number, raw: number }>(sql`
    select count(*) as total, coalesce(sum(state = 'active'), 0) as active,
      coalesce(sum(state = 'trashed'), 0) as trashed, coalesce(sum(size), 0) as raw
    from ${messages}`)
  const dbFile = db.get<{ bytes: number }>(sql`select page_count * page_size as bytes from pragma_page_count(), pragma_page_size()`)
  const usage = blobUsage(blobs.root)
  return {
    messages: counts,
    storage: { database: dbFile?.bytes ?? 0, blobs: usage.bytes, blobFiles: usage.files },
  }
})
