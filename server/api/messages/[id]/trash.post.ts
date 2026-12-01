import { removeLocally } from '../../../services/trash'

/** Moves an archived message to the local Trash ("Removed by you"). Gmail is not changed. */
export default defineEventHandler((event) => {
  const moved = removeLocally(useDb(), [idParam(event)])
  if (!moved) throw createError({ statusCode: 404, statusMessage: 'Message not found in the archive' })
  return { ok: true }
})
