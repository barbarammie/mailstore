import { join, resolve } from 'node:path'
import { createDb, type Db } from '../db/client'
import type { accounts } from '../db/schema'
import { BlobStore } from '../services/blobs'
import { decryptSecret } from '../services/crypto'
import { GmailProvider, type OAuthConfig } from '../sync/gmail'
import { GmailImapSource } from '../sync/imap'
import type { RunnerDeps } from '../sync/runner'

let db: Db | undefined
let blobs: BlobStore | undefined

function dataDir() {
  return resolve(useRuntimeConfig().dataDir)
}

/** Process-wide database connection at <dataDir>/mailstore.db */
export function useDb(): Db {
  db ??= createDb(join(dataDir(), 'mailstore.db'))
  return db
}

/** Raw message store at <dataDir>/blobs */
export function useBlobs(): BlobStore {
  blobs ??= new BlobStore(join(dataDir(), 'blobs'))
  return blobs
}

function isLoopback(url: URL) {
  return ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
}

/**
 * Google only accepts https redirect URIs, or plain http to localhost. When the app is reached
 * over plain http on a LAN address (e.g. a Raspberry Pi), the redirect goes to localhost
 * instead: the browser shows an error page and the user pastes that URL into the app.
 */
export function oauthConfig(): OAuthConfig & { pasteMode: boolean } {
  const config = useRuntimeConfig()
  const base = new URL(config.baseUrl)
  const direct = base.protocol === 'https:' || isLoopback(base)
  const redirectBase = direct ? base.origin : 'http://localhost'
  return {
    clientId: config.googleClientId,
    clientSecret: config.googleClientSecret,
    redirectUri: `${redirectBase}/api/auth/google/callback`,
    pasteMode: !direct,
  }
}

export function providerFor(account: typeof accounts.$inferSelect) {
  const token = decryptSecret(account.refreshTokenEnc, useRuntimeConfig().secretKey)
  return new GmailProvider(oauthConfig(), token, `account:${account.id}`)
}

/** IMAP access from the stored (encrypted) app password, or null when none is stored */
export function imapFor(account: typeof accounts.$inferSelect) {
  if (!account.imapPasswordEnc) return null
  return new GmailImapSource(account.email, decryptSecret(account.imapPasswordEnc, useRuntimeConfig().secretKey))
}

export function useSyncDeps(): RunnerDeps {
  return {
    db: useDb(),
    blobs: useBlobs(),
    providerFor,
    imapFor,
    reconcileDays: Number(useRuntimeConfig().reconcileDays) || 7,
  }
}
