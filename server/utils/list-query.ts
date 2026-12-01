import { z } from 'zod'

/** Query string shared by the message list and the export endpoints */
export const listQuerySchema = z.object({
  account: z.coerce.number().int().positive().optional(),
  folder: z.enum(['all', 'label', 'trash']).default('all'),
  label: z.string().max(200).optional(),
  trash: z.enum(['trash', 'gone', 'removed']).optional(),
  q: z.string().max(500).optional(),
  cursor: z.string().max(64).optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
})

export function toListQuery(q: z.infer<typeof listQuerySchema>) {
  return { accountId: q.account, folder: q.folder, label: q.label, trash: q.trash, q: q.q, cursor: q.cursor, limit: q.limit }
}
