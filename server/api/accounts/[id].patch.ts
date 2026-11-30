import { eq } from 'drizzle-orm'
import { z } from 'zod'
import { accounts } from '../../db/schema'

const body = z.object({ syncEnabled: z.boolean() })

export default defineEventHandler(async (event) => {
  const id = idParam(event)
  const { syncEnabled } = await readValidatedBody(event, body.parse)
  const changed = useDb().update(accounts).set({ syncEnabled }).where(eq(accounts.id, id)).run().changes
  if (!changed) throw createError({ statusCode: 404, statusMessage: 'Account not found' })
  return { ok: true }
})
