import { z } from 'zod'

const query = z.object({ code: z.string().optional(), state: z.string().optional(), error: z.string().optional() })

export default defineEventHandler(async (event) => {
  const q = await getValidatedQuery(event, query.parse)
  if (q.error || !q.code || !q.state) {
    return sendRedirect(event, `/settings?error=${encodeURIComponent(q.error ?? 'Authorization was cancelled')}`)
  }
  try {
    const account = await completeAuthorization(q.code, q.state)
    return sendRedirect(event, `/settings?added=${encodeURIComponent(account.email)}`)
  }
  catch (err) {
    const message = (err as { statusMessage?: string }).statusMessage ?? (err as Error).message
    return sendRedirect(event, `/settings?error=${encodeURIComponent(message)}`)
  }
})
