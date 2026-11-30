import { mboxStream } from '../services/export'

/** Streams the messages matching the list filters as an mbox (mboxrd) file. */
export default defineEventHandler(async (event) => {
  const q = await getValidatedQuery(event, listQuerySchema.parse)
  const { cursor: _c, limit: _l, ...query } = toListQuery(q)
  const stamp = new Date().toISOString().slice(0, 10)
  const scope = q.folder === 'trash' ? 'trash' : q.folder === 'label' && q.label ? q.label.toLowerCase() : 'all'
  setResponseHeaders(event, {
    'content-type': 'application/mbox',
    'content-disposition': `attachment; filename="mailstore-${scope.replace(/[^\w-]+/g, '_')}-${stamp}.mbox"`,
  })
  return sendStream(event, mboxStream(useDb(), useBlobs(), query))
})
