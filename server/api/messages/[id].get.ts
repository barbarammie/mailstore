import { messageRow } from '../../services/query'
import { renderMessage } from '../../services/render'

export default defineEventHandler(async (event) => {
  const id = idParam(event)
  const row = messageRow(useDb(), id)
  if (!row) throw createError({ statusCode: 404, statusMessage: 'Message not found' })
  const { blobHash, ...message } = row
  let body: Awaited<ReturnType<typeof renderMessage>> | null = null
  let bodyError: string | null = null
  try {
    body = await renderMessage(useBlobs().get(blobHash), id)
  }
  catch (err) {
    bodyError = `The stored message could not be read: ${(err as Error).message}`
  }
  return {
    ...message,
    to: JSON.parse(message.toJson) as { name: string, address: string }[],
    cc: JSON.parse(message.ccJson) as { name: string, address: string }[],
    body,
    bodyError,
  }
})
