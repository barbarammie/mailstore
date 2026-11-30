import { restoreLocally } from '../../../services/trash'

/** Moves a message out of the local Trash. Gmail is not changed. */
export default defineEventHandler((event) => {
  const restored = restoreLocally(useDb(), [idParam(event)])
  if (!restored) throw createError({ statusCode: 404, statusMessage: 'Message not found in Trash' })
  return { ok: true }
})
