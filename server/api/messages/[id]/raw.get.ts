import { messageRow } from '../../../services/query'

/** Original RFC822 message as an .eml download */
export default defineEventHandler((event) => {
  const row = messageRow(useDb(), idParam(event))
  if (!row) throw createError({ statusCode: 404, statusMessage: 'Message not found' })
  const name = (row.subject || 'message').replace(/[^\w\- ]+/g, '').trim().slice(0, 80) || 'message'
  setResponseHeaders(event, {
    'content-type': 'message/rfc822',
    'content-disposition': `attachment; filename="${name}.eml"`,
  })
  return useBlobs().get(row.blobHash)
})
