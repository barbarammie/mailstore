import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { BlobStore } from '../../server/services/blobs'
import { decryptSecret, encryptSecret } from '../../server/services/crypto'
import { asctime, mboxEntry } from '../../server/services/export'
import { parseSearch } from '../../server/services/query'

describe('BlobStore', () => {
  it('round-trips, deduplicates and compresses', () => {
    const store = new BlobStore(mkdtempSync(join(tmpdir(), 'blobs-')))
    const raw = Buffer.from('Subject: x\r\n\r\n' + 'hello '.repeat(1000))
    const hash = store.put(raw)
    expect(store.put(raw)).toBe(hash)
    expect(store.get(hash).equals(raw)).toBe(true)
    expect(readFileSync(store.path(hash)).length).toBeLessThan(raw.length / 10)
    store.delete(hash)
    expect(store.has(hash)).toBe(false)
  })

  it('rejects path traversal', () => {
    const store = new BlobStore(mkdtempSync(join(tmpdir(), 'blobs-')))
    expect(() => store.path('../../etc/passwd')).toThrow()
  })
})

describe('crypto', () => {
  const secret = 'x'.repeat(32)
  it('round-trips and detects tampering', () => {
    const enc = encryptSecret('refresh-token', secret)
    expect(enc).not.toContain('refresh-token')
    expect(decryptSecret(enc, secret)).toBe('refresh-token')
    expect(() => decryptSecret(enc, 'y'.repeat(32))).toThrow()
  })
  it('requires a long secret', () => {
    expect(() => encryptSecret('a', 'short')).toThrow(/NUXT_SECRET_KEY/)
  })
})

describe('mbox', () => {
  it('formats asctime dates', () => {
    expect(asctime(Date.UTC(2026, 8, 1, 10, 0, 0))).toBe('Tue Sep  1 10:00:00 2026')
  })
  it('quotes From lines and keeps bytes', () => {
    const raw = Buffer.from('Subject: é\r\n\r\nFrom me\r\n>From you\r\n', 'utf8')
    const out = mboxEntry(raw, 'a@b.c', 0).toString('utf8')
    expect(out).toBe('From a@b.c Thu Jan  1 00:00:00 1970\nSubject: é\r\n\r\n>From me\r\n>>From you\r\n\n')
  })
})

describe('parseSearch', () => {
  it('parses operators and phrases', () => {
    expect(parseSearch('from:alice "big deal" has:attachment after:2026-01-01 subject:"q3 report" foo')).toEqual({
      text: ['big deal', 'foo'],
      from: ['alice'],
      to: [],
      subject: ['q3 report'],
      hasAttachment: true,
      after: Date.UTC(2026, 0, 1),
    })
  })
})
