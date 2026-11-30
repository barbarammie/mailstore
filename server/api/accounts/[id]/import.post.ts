import { eq } from 'drizzle-orm'
import { z } from 'zod'
import { accounts } from '../../../db/schema'
import { GmailImapSource } from '../../../sync/imap'
import { isRunning, runSync } from '../../../sync/runner'

const body = z.object({
  // Google shows app passwords as four groups of four letters; spaces are optional
  appPassword: z.string().transform(s => s.replace(/\s+/g, '')).pipe(z.string().min(8).max(64)),
})

/**
 * Fast first import over IMAP with an app password. The password is only used for this
 * connection: it is never stored or logged. Logs in before answering, so a wrong password is
 * reported right away; the import itself runs in the background (progress via GET /api/accounts).
 */
export default defineEventHandler(async (event) => {
  const id = idParam(event)
  const { appPassword } = await readValidatedBody(event, body.parse)
  const account = useDb().select().from(accounts).where(eq(accounts.id, id)).get()
  if (!account) throw createError({ statusCode: 404, statusMessage: 'Account not found' })
  if (isRunning(id)) throw createError({ statusCode: 409, statusMessage: 'A sync is running for this account; wait until it has finished' })

  const imap = new GmailImapSource(account.email, appPassword)
  try {
    await imap.connect()
  }
  catch (err) {
    throw createError({ statusCode: 400, statusMessage: (err as Error).message })
  }

  runSync(useSyncDeps(), id, 'import', { imap }).catch((err) => {
    console.error(`[import] account ${id} failed:`, err instanceof Error ? err.message : err)
  })
  setResponseStatus(event, 202)
  return { started: true }
})
