import { eq } from 'drizzle-orm'
import { z } from 'zod'
import { accounts } from '../../../db/schema'
import { isRunning, logRunEnd, runSync } from '../../../sync/runner'

const body = z.object({
  mode: z.enum(['auto', 'full']).default('auto'),
  refreshLabels: z.boolean().default(false),
})

/** Starts a sync in the background; progress is visible through GET /api/accounts */
export default defineEventHandler(async (event) => {
  const id = idParam(event)
  const { mode, refreshLabels } = await readValidatedBody(event, b => body.parse(b ?? {}))
  if (!useDb().select({ id: accounts.id }).from(accounts).where(eq(accounts.id, id)).get()) {
    throw createError({ statusCode: 404, statusMessage: 'Account not found' })
  }
  if (isRunning(id)) throw createError({ statusCode: 409, statusMessage: 'A sync is already running for this account' })

  runSync(useSyncDeps(), id, mode, { refreshLabels }).catch(err => logRunEnd('sync', id, err))
  setResponseStatus(event, 202)
  return { started: true }
})
