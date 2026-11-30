import { and, eq } from 'drizzle-orm'
import { messages } from '../../db/schema'
import { purge } from '../../services/trash'

/** Permanently removes a message from the archive. Only allowed from the local Trash. */
export default defineEventHandler((event) => {
  const id = idParam(event)
  const db = useDb()
  const row = db.select({ id: messages.id }).from(messages).where(and(eq(messages.id, id), eq(messages.state, 'trashed'))).get()
  if (!row) throw createError({ statusCode: 404, statusMessage: 'Message not found in Trash' })
  purge(db, useBlobs(), [id])
  return { ok: true }
})
