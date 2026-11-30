import { eq } from 'drizzle-orm'
import { z } from 'zod'
import { accounts } from '../../../db/schema'
import { encryptSecret } from '../../../services/crypto'
import { GmailImapSource, ImapAuthError } from '../../../sync/imap'
import { isRunning, logRunEnd, runSync, stopSync } from '../../../sync/runner'

const body = z.object({
  // Google shows app passwords as four groups of four letters; spaces are optional.
  // Omitted: use the stored app password.
  appPassword: z.string().transform(s => s.replace(/\s+/g, '')).pipe(z.string().min(8).max(64)).optional(),
  remember: z.boolean().default(false),
})

/**
 * Fast import over IMAP with an app password: the one given (optionally remembered, encrypted)
 * or the stored one. Logs in before answering, so a wrong password is reported right away; the
 * import itself runs in the background (progress via GET /api/accounts). The password is never
 * logged, and only stored when `remember` is set.
 */
export default defineEventHandler(async (event) => {
  const id = idParam(event)
  const { appPassword, remember } = await readValidatedBody(event, b => body.parse(b ?? {}))
  const db = useDb()
  const account = db.select().from(accounts).where(eq(accounts.id, id)).get()
  if (!account) throw createError({ statusCode: 404, statusMessage: 'Account not found' })
  const imap = appPassword ? new GmailImapSource(account.email, appPassword) : imapFor(account)
  if (!imap) throw createError({ statusCode: 400, statusMessage: 'No app password is stored for this account; enter one' })
  try {
    await imap.connect()
  }
  catch (err) {
    if (err instanceof ImapAuthError && !appPassword) {
      // The stored password no longer works (deleted or revoked in Google): forget it
      db.update(accounts).set({ imapPasswordEnc: null }).where(eq(accounts.id, id)).run()
      throw createError({ statusCode: 400, statusMessage: 'Gmail rejected the stored app password, so it was removed. Create a new one and enter it.' })
    }
    throw createError({ statusCode: 400, statusMessage: (err as Error).message })
  }

  // A running (slower) sync gives way: stop it and wait until its requests in flight are done
  if (isRunning(id)) {
    stopSync(id)
    const deadline = Date.now() + 60_000
    while (isRunning(id) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 250))
    if (isRunning(id)) {
      await imap.close().catch(() => {})
      throw createError({ statusCode: 409, statusMessage: 'The running sync did not stop in time; try again in a moment' })
    }
  }

  if (appPassword && remember) {
    db.update(accounts).set({ imapPasswordEnc: encryptSecret(appPassword, useRuntimeConfig().secretKey) }).where(eq(accounts.id, id)).run()
  }

  runSync(useSyncDeps(), id, 'import', { imap }).catch(err => logRunEnd('import', id, err))
  setResponseStatus(event, 202)
  return { started: true }
})
