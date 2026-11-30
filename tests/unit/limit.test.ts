import { describe, expect, it } from 'vitest'
import { isQuotaError, RateLimiter, withRetry } from '../../server/sync/limit'

function httpError(status: number, message: string, reason?: string) {
  return Object.assign(new Error(message), { status, response: { status }, errors: reason ? [{ reason }] : undefined })
}

/** Limiter on a fake clock: wait() advances time instead of sleeping */
function fakeLimiter(opts: ConstructorParameters<typeof RateLimiter>[0] = {}) {
  let now = 0
  const waits: number[] = []
  const limiter = new RateLimiter({
    ...opts,
    now: () => now,
    wait: async (ms) => {
      waits.push(ms)
      now += ms
    },
  })
  return { limiter, waits, advance: (ms: number) => (now += ms) }
}

describe('isQuotaError', () => {
  it('recognises Gmail rate and quota errors', () => {
    expect(isQuotaError(httpError(429, 'Too Many Requests'))).toBe(true)
    expect(isQuotaError(httpError(403, 'Quota exceeded for quota metric \'Total Query Cost\' and limit \'Units per minute per user\''))).toBe(true)
    expect(isQuotaError(httpError(403, 'User-rate limit exceeded'))).toBe(true)
    expect(isQuotaError(httpError(403, 'Forbidden', 'userRateLimitExceeded'))).toBe(true)
  })
  it('does not treat permission errors as quota errors', () => {
    expect(isQuotaError(httpError(403, 'Request had insufficient authentication scopes.'))).toBe(false)
    expect(isQuotaError(httpError(401, 'invalid_grant'))).toBe(false)
  })
})

describe('RateLimiter', () => {
  it('spaces requests by quota units', async () => {
    const { limiter, waits } = fakeLimiter({ rate: 10 })
    await limiter.acquire(5)
    await limiter.acquire(5)
    await limiter.acquire(5)
    expect(waits).toEqual([500, 500])
  })

  it('slows down by a quarter once per burst of errors and pauses everyone', async () => {
    const { limiter, waits } = fakeLimiter({ rate: 100, pauseMs: 20_000 })
    limiter.penalize()
    limiter.penalize()
    expect(limiter.rate).toBe(75)
    await limiter.acquire(5)
    expect(waits).toEqual([20_000])
  })

  it('speeds up by 10% per quiet 30 seconds, up to the maximum', () => {
    const { limiter, advance } = fakeLimiter({ rate: 10, max: 12 })
    limiter.reward()
    expect(limiter.rate).toBe(10)
    advance(30_000)
    limiter.reward()
    limiter.reward()
    expect(limiter.rate).toBeCloseTo(11)
    advance(30_000)
    limiter.reward()
    expect(limiter.rate).toBe(12)
  })

  it('does not speed up within a minute of a quota error', () => {
    const { limiter, advance } = fakeLimiter({ rate: 10 })
    advance(30_000)
    limiter.penalize()
    advance(40_000)
    limiter.reward()
    expect(limiter.rate).toBe(7.5)
    advance(30_000)
    limiter.reward()
    expect(limiter.rate).toBeCloseTo(8.25)
  })
})

describe('withRetry', () => {
  it('retries quota errors through the limiter and then succeeds', async () => {
    const { limiter } = fakeLimiter({ rate: 100, pauseMs: 1000 })
    let calls = 0
    const result = await withRetry(async () => {
      if (++calls < 3) throw httpError(403, 'Quota exceeded for quota metric')
      return 'ok'
    }, { limiter, units: 5 })
    expect(result).toBe('ok')
    expect(calls).toBe(3)
    expect(limiter.rate).toBeLessThan(100)
  })

  it('does not retry other client errors', async () => {
    let calls = 0
    await expect(withRetry(async () => {
      calls++
      throw httpError(400, 'Bad Request')
    })).rejects.toThrow('Bad Request')
    expect(calls).toBe(1)
  })
})
