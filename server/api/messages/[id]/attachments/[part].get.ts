import { eq } from 'drizzle-orm'
import { messages } from '../../../../db/schema'
import { parseRaw } from '../../../../services/parse'

const INLINE_TYPES = /^image\/(png|jpe?g|gif|webp|bmp)$/i

/** Extracts one attachment from the stored message. Only plain images are ever shown inline. */
export default defineEventHandler(async (event) => {
  const id = idParam(event)
  const part = Number(getRouterParam(event, 'part'))
  const row = useDb().select({ blobHash: messages.blobHash }).from(messages).where(eq(messages.id, id)).get()
  if (!row || !Number.isInteger(part) || part < 0) throw createError({ statusCode: 404, statusMessage: 'Attachment not found' })

  const mail = await parseRaw(useBlobs().get(row.blobHash))
  const attachment = mail.attachments[part]
  if (!attachment) throw createError({ statusCode: 404, statusMessage: 'Attachment not found' })

  const type = attachment.contentType || 'application/octet-stream'
  const inline = getQuery(event).inline === '1' && INLINE_TYPES.test(type)
  const filename = (attachment.filename || `attachment-${part + 1}`).replace(/["\r\n]/g, '')
  setResponseHeaders(event, {
    'content-type': inline ? type : 'application/octet-stream',
    'content-disposition': `${inline ? 'inline' : 'attachment'}; filename="${filename.replace(/[^\x20-\x7e]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(filename)}`,
    'x-content-type-options': 'nosniff',
    'content-security-policy': 'sandbox',
    'cache-control': 'private, max-age=86400',
  })
  return attachment.content
})
