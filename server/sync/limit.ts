/** Runs fn over items with at most `concurrency` in flight; results keep input order. */
export async function mapLimit<T, R>(items: readonly T[], concurrency: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length)
  let next = 0
  async function worker() {
    while (next < items.length) {
      const i = next++
      results[i] = await fn(items[i]!, i)
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker))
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

function isRetryable(err: unknown): boolean {
  const status = statusOf(err)
  if (status === 429 || (status !== undefined && status >= 500)) return true
  // Gmail signals per-user rate limits as 403 rateLimitExceeded / userRateLimitExceeded
  if (status === 403) return /rate ?limit/i.test(String((err as Error)?.message))
  const code = (err as { code?: string })?.code
  return typeof code === 'string' && ['ECONNRESET', 'ETIMEDOUT', 'EAI_AGAIN', 'ECONNREFUSED'].includes(code)
}

export function isNotFound(err: unknown): boolean {
  return statusOf(err) === 404
}

/** Retries rate limits, 5xx and network errors with exponential backoff and jitter. */
export async function withRetry<T>(fn: () => Promise<T>, attempts = 6): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn()
    }
    catch (err) {
      if (attempt >= attempts - 1 || !isRetryable(err)) throw err
      await sleep(Math.min(60_000, 1000 * 2 ** attempt) * (0.5 + Math.random() / 2))
    }
  }
}
