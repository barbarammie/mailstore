import { randomBytes } from 'node:crypto'
import { upsertAccount } from '../services/accounts'
import { encryptSecret } from '../services/crypto'
import { GmailProvider, GMAIL_SCOPES, oauthClient } from '../sync/gmail'

// Pending authorization requests (state -> expiry); single process, so memory is enough
const pending = new Map<string, number>()
const TTL = 15 * 60_000

export function authorizationUrl() {
  const config = oauthConfig()
  if (!config.clientId || !config.clientSecret) {
    throw createError({ statusCode: 503, statusMessage: 'Google OAuth is not configured: set NUXT_GOOGLE_CLIENT_ID and NUXT_GOOGLE_CLIENT_SECRET (see README)' })
  }
  const state = randomBytes(16).toString('hex')
  const now = Date.now()
  for (const [key, exp] of pending) if (exp < now) pending.delete(key)
  pending.set(state, now + TTL)
  const url = oauthClient(config).generateAuthUrl({
    access_type: 'offline',
    // Always show the account chooser, so adding a second account never picks the signed-in one
    prompt: 'select_account consent',
    scope: GMAIL_SCOPES,
    state,
  })
  return { url, pasteMode: config.pasteMode, redirectUri: config.redirectUri }
}

/** Exchanges the authorization code for a refresh token and stores the account. */
export async function completeAuthorization(code: string, state: string) {
  const expires = pending.get(state)
  if (!expires || expires < Date.now()) {
    throw createError({ statusCode: 400, statusMessage: 'Authorization expired or unknown; start again' })
  }
  pending.delete(state)

  const config = oauthConfig()
  const { tokens } = await oauthClient(config).getToken(code)
  if (!tokens.refresh_token) {
    throw createError({ statusCode: 400, statusMessage: 'Google returned no refresh token; remove the app from your Google account permissions and try again' })
  }
  if (!tokens.scope?.includes('gmail.readonly')) {
    throw createError({ statusCode: 400, statusMessage: 'Gmail read access was not granted' })
  }
  const { email } = await new GmailProvider(config, tokens.refresh_token).getProfile()
  return upsertAccount(useDb(), email, encryptSecret(tokens.refresh_token, useRuntimeConfig().secretKey))
}
