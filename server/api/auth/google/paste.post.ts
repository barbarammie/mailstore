import { z } from 'zod'

const body = z.object({ url: z.string().min(1) })

/** Fallback for plain-http LAN setups: the user pastes the localhost URL Google redirected to. */
export default defineEventHandler(async (event) => {
  const { url } = await readValidatedBody(event, body.parse)
  let params: URLSearchParams
  try {
    params = new URL(url.trim()).searchParams
  }
  catch {
    throw createError({ statusCode: 400, statusMessage: 'That is not a URL' })
  }
  const code = params.get('code')
  const state = params.get('state')
  if (!code || !state) {
    throw createError({ statusCode: 400, statusMessage: params.get('error') ?? 'The URL has no authorization code' })
  }
  const account = await completeAuthorization(code, state)
  return { email: account.email }
})
