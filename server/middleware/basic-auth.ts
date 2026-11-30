import { timingSafeEqual } from 'node:crypto'

const OPEN_PATHS = new Set(['/api/health'])

function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a)
  const bb = Buffer.from(b)
  return ab.length === bb.length && timingSafeEqual(ab, bb)
}

/**
 * Optional single-user HTTP Basic Auth, enabled when NUXT_BASIC_AUTH_USER and
 * NUXT_BASIC_AUTH_PASSWORD are set. Only use it over HTTPS (reverse proxy).
 */
export default defineEventHandler((event) => {
  const { basicAuthUser: user, basicAuthPassword: password } = useRuntimeConfig(event)
  if (!user || !password || OPEN_PATHS.has(event.path)) return

  const header = getRequestHeader(event, 'authorization') ?? ''
  const [scheme, encoded] = header.split(' ')
  if (scheme === 'Basic' && encoded) {
    const decoded = Buffer.from(encoded, 'base64').toString('utf8')
    const sep = decoded.indexOf(':')
    if (sep > 0 && safeEqual(decoded.slice(0, sep), user) && safeEqual(decoded.slice(sep + 1), password)) return
  }

  setResponseHeader(event, 'WWW-Authenticate', 'Basic realm="Mailstore", charset="UTF-8"')
  throw createError({ statusCode: 401, statusMessage: 'Authentication required' })
})
