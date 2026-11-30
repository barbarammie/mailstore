import { deleteAccount } from '../../services/accounts'
import { isRunning } from '../../sync/runner'

/** Removes the account and its whole local archive. Gmail itself is never touched. */
export default defineEventHandler((event) => {
  const id = idParam(event)
  if (isRunning(id)) throw createError({ statusCode: 409, statusMessage: 'Wait for the running sync to finish' })
  if (!deleteAccount(useDb(), useBlobs(), id)) throw createError({ statusCode: 404, statusMessage: 'Account not found' })
  return { ok: true }
})
