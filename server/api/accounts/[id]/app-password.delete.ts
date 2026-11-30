import { eq } from 'drizzle-orm'
import { accounts } from '../../../db/schema'

/** Forgets the stored app password; syncing continues through the read-only API. */
export default defineEventHandler((event) => {
  const id = idParam(event)
  const changed = useDb().update(accounts).set({ imapPasswordEnc: null }).where(eq(accounts.id, id)).run().changes
  if (!changed) throw createError({ statusCode: 404, statusMessage: 'Account not found' })
  return { ok: true }
})
