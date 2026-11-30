import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto'

const keys = new Map<string, Buffer>()

function keyFor(secret: string): Buffer {
  if (!secret || secret.length < 32) {
    throw new Error('NUXT_SECRET_KEY must be set to a random string of at least 32 characters')
  }
  let key = keys.get(secret)
  if (!key) {
    key = scryptSync(secret, 'mailstore.v1', 32)
    keys.set(secret, key)
  }
  return key
}

/** AES-256-GCM; output is `v1.<iv>.<tag>.<ciphertext>` in base64url */
export function encryptSecret(plain: string, secret: string): string {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', keyFor(secret), iv)
  const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()])
  return ['v1', iv, cipher.getAuthTag(), data].map(p => typeof p === 'string' ? p : p.toString('base64url')).join('.')
}

export function decryptSecret(token: string, secret: string): string {
  const [version, iv, tag, data] = token.split('.')
  if (version !== 'v1' || !iv || !tag || !data) throw new Error('Unsupported encrypted value')
  const decipher = createDecipheriv('aes-256-gcm', keyFor(secret), Buffer.from(iv, 'base64url'))
  decipher.setAuthTag(Buffer.from(tag, 'base64url'))
  return Buffer.concat([decipher.update(Buffer.from(data, 'base64url')), decipher.final()]).toString('utf8')
}
