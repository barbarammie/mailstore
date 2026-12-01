import { z } from 'zod'
import { applyBulk, BULK_ACTIONS, resolveSelection } from '../../services/bulk'

const body = z.object({
  action: z.enum(BULK_ACTIONS),
  ids: z.array(z.number().int().positive()).max(100_000).optional(),
  /** "Select all N matching": the folder/search of the list, same fields as GET /api/messages */
  query: listQuerySchema.omit({ cursor: true, limit: true }).optional(),
}).refine(b => !!b.ids !== !!b.query, 'Send either ids or query')

/** Restore, move to the local Trash or delete forever, for a selection. Gmail is not changed. */
export default defineEventHandler(async (event) => {
  const { action, ids, query } = await readValidatedBody(event, body.parse)
  const db = useDb()
  const selection = ids ? { ids } : { query: toListQuery(query!) }
  const changed = applyBulk(db, useBlobs(), action, resolveSelection(db, selection))
  return { changed }
})
