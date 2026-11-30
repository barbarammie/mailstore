import { listMessages } from '../../services/query'

export default defineEventHandler(async (event) => {
  const q = await getValidatedQuery(event, listQuerySchema.parse)
  const result = listMessages(useDb(), toListQuery(q))
  return { ...result, items: result.items.map(({ blobHash: _, ...item }) => item) }
})
