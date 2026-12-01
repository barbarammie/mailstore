import { z } from 'zod'
import { purge, trashedIds } from '../../services/trash'

const body = z.object({
  accountId: z.number().int().positive().optional(),
  status: z.enum(['trash', 'gone', 'removed']).optional(),
})

/** Empties the local Trash (optionally one account / one kind). Gmail is not changed. */
export default defineEventHandler(async (event) => {
  const opts = await readValidatedBody(event, b => body.parse(b ?? {}))
  const db = useDb()
  return { purged: purge(db, useBlobs(), trashedIds(db, opts)) }
})
