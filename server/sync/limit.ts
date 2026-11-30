/**
 * Runs fn over items with at most `concurrency` in flight; results keep input order.
 * After the first error no new items are started, and it only rejects once the calls in
 * flight have finished, so nothing keeps writing after the caller has moved on.
 */
export async function mapLimit<T, R>(items: readonly T[], concurrency: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length)
  let next = 0
  let failure: { error: unknown } | undefined
  async function worker() {
    while (!failure && next < items.length) {
      const i = next++
      try {
        results[i] = await fn(items[i]!, i)
      }
      catch (error) {
        failure ??= { error }
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker))
  if (failure) throw failure.error
  return results
}

export function sleep(ms: number) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

function statusOf(err: unknown): number | undefined {
  const e = err as { status?: number, code?: number | string, response?: { status?: number } }
  const status = e?.response?.status ?? e?.status ?? (typeof e?.code === 'number' ? e.code : undefined)
  return typeof status === 'number' ? status : undefined
}

function errorText(err: unknown): string {
  const e = err as { message?: string, errors?: { reason?: string }[], response?: { data?: unknown } }
  const reasons = (e?.errors ?? []).map(x => x.reason ?? '').join(' ')
  return `${e?.message ?? ''} ${reasons} ${JSON.stringify(e?.response?.data ?? '')}`
}

/**
 * Gmail reports per-user rate limits as 429, or as 403 with reasons like rateLimitExceeded,
 * userRateLimitExceeded or "Quota exceeded for quota metric ... per minute per user".
 */
export function isQuotaError(err: unknown): boolean {
  const status = statusOf(err)
  if (status === 429) return true
  return status === 403 && /quota exceeded|rate ?limit|ratelimitexceeded|userratelimitexceeded/i.test(errorText(err))
}

function isTransient(err: unknown): boolean {
  const status = statusOf(err)
  if (status !== undefined && status >= 500) return true
  const code = (err as { code?: string })?.code
  return typeof code === 'string' && ['ECONNRESET', 'ETIMEDOUT', 'EAI_AGAIN', 'ECONNREFUSED', 'ENOTFOUND'].includes(code)
}

export function isNotFound(err: unknown): boolean {
  return statusOf(err) === 404
}

export interface RateLimiterOptions {
  /** Starting budget in Gmail quota units per second */
  rate?: number
  min?: number
  max?: number
  /** How long everything waits after a quota error (Gmail's limit is per minute) */
  pauseMs?: number
  now?: () => number
  wait?: (ms: number) => Promise<unknown>
  /** Called after a quota error lowered the rate */
  onPenalty?: (rate: number, pauseMs: number) => void
}

/**
 * Paces requests by Gmail quota units (as documented: 5 per message), shared by all parallel
 * workers of one account. The real limit differs per project: new projects get 6,000 units per
 * minute per user in Google's newer cost model, which works out to only ~8 documented units/s
 * (~100 messages per minute). So the limiter starts there and finds the limit itself:
 * - a quota error lowers the rate by 25% and pauses everything briefly;
 * - every 30 s without errors raises it by 10%, so a raised quota is picked up automatically.
 */
export class RateLimiter {
  rate: number
  private readonly min: number
  private readonly max: number
  private readonly pauseMs: number
  private readonly now: () => number
  private readonly wait: (ms: number) => Promise<unknown>
  private readonly onPenalty?: (rate: number, pauseMs: number) => void
  private nextSlot = 0
  private pausedUntil = 0
  private lastPenalty = -Infinity
  private lastIncrease: number

  constructor(opts: RateLimiterOptions = {}) {
    this.rate = opts.rate ?? 8
    this.min = opts.min ?? 1
    this.max = opts.max ?? 250
    this.pauseMs = opts.pauseMs ?? 20_000
    this.now = opts.now ?? Date.now
    this.wait = opts.wait ?? sleep
    this.onPenalty = opts.onPenalty
    this.lastIncrease = this.now()
  }

  /** Waits until `units` may be spent. */
  async acquire(units: number) {
    const now = this.now()
    const start = Math.max(now, this.nextSlot, this.pausedUntil)
    this.nextSlot = start + (units / this.rate) * 1000
    if (start > now) await this.wait(start - now)
  }

  /** A quota error: slow down and let the per-minute window roll over. */
  penalize() {
    const now = this.now()
    // Parallel requests fail together; count that as one penalty
    if (now - this.lastPenalty > 5000) {
      this.rate = Math.max(this.min, this.rate * 0.75)
      this.lastPenalty = now
      this.onPenalty?.(this.rate, this.pauseMs)
    }
    this.pausedUntil = Math.max(this.pausedUntil, now + this.pauseMs)
    this.nextSlot = Math.max(this.nextSlot, this.pausedUntil)
  }

  /** A successful request: every 30 s without quota errors, speed up by 10%. */
  reward() {
    const now = this.now()
    if (now - this.lastPenalty < 60_000 || now - this.lastIncrease < 30_000) return
    this.rate = Math.min(this.max, this.rate * 1.1)
    this.lastIncrease = now
  }
}

export interface RetryOptions {
  limiter?: RateLimiter
  /** Gmail quota units this call costs */
  units?: number
  /** Attempts for network errors and 5xx */
  attempts?: number
  /** Attempts for quota errors; each waits for the limiter's pause */
  quotaAttempts?: number
}

/**
 * Runs a Gmail call through the rate limiter. Quota errors slow the limiter down and retry;
 * 5xx and network errors retry with exponential backoff and jitter.
 */
export async function withRetry<T>(fn: () => Promise<T>, opts: RetryOptions = {}): Promise<T> {
  const { limiter, units = 5, attempts = 6, quotaAttempts = 20 } = opts
  let transientFailures = 0
  let quotaFailures = 0
  for (;;) {
    await limiter?.acquire(units)
    try {
      const result = await fn()
      limiter?.reward()
      return result
    }
    catch (err) {
      if (isQuotaError(err)) {
        if (++quotaFailures >= quotaAttempts) throw err
        if (limiter) limiter.penalize()
        else await sleep(30_000)
        continue
      }
      if (!isTransient(err) || ++transientFailures >= attempts) throw err
      await sleep(Math.min(60_000, 1000 * 2 ** transientFailures) * (0.5 + Math.random() / 2))
    }
  }
}
