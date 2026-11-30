import { stopSync } from '../../../sync/runner'

/** Stops the running sync of an account (after the requests in flight). Nothing is lost. */
export default defineEventHandler((event) => {
  if (!stopSync(idParam(event))) throw createError({ statusCode: 409, statusMessage: 'No sync is running for this account' })
  return { stopping: true }
})
