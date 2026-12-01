import { z } from 'zod'
import { mboxStreamForIds } from '../services/export'

const body = z.object({ ids: z.array(z.number().int().positive()).min(1).max(100_000) })

/** Streams the selected messages as one mbox file (POST, since a selection can be large). */
export default defineEventHandler(async (event) => {
  const { ids } = await readValidatedBody(event, body.parse)
  const stamp = new Date().toISOString().slice(0, 10)
  setResponseHeaders(event, {
    'content-type': 'application/mbox',
    'content-disposition': `attachment; filename="mailstore-selection-${stamp}.mbox"`,
  })
  return sendStream(event, mboxStreamForIds(useDb(), useBlobs(), ids))
})
