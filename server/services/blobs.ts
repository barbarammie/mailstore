import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { zstdCompressSync, zstdDecompressSync, constants } from 'node:zlib'

/**
 * Content-addressed store for raw RFC822 messages: <root>/ab/cd/<sha256>.eml.zst.
 * Identical messages (same bytes) are stored once.
 */
export class BlobStore {
  constructor(readonly root: string) {
    mkdirSync(root, { recursive: true })
  }

  static hash(raw: Buffer): string {
    return createHash('sha256').update(raw).digest('hex')
  }

  path(hash: string): string {
    if (!/^[0-9a-f]{64}$/.test(hash)) throw new Error(`Invalid blob hash: ${hash}`)
    return join(this.root, hash.slice(0, 2), hash.slice(2, 4), `${hash}.eml.zst`)
  }

  has(hash: string): boolean {
    return existsSync(this.path(hash))
  }

  /** Stores the message and returns its hash. Writes are atomic (temp file + rename). */
  put(raw: Buffer): string {
    const hash = BlobStore.hash(raw)
    const target = this.path(hash)
    if (existsSync(target)) return hash
    mkdirSync(join(target, '..'), { recursive: true })
    const tmp = `${target}.${randomBytes(4).toString('hex')}.tmp`
    writeFileSync(tmp, zstdCompressSync(raw, { params: { [constants.ZSTD_c_compressionLevel]: 6 } }))
    renameSync(tmp, target)
    return hash
  }

  get(hash: string): Buffer {
    return zstdDecompressSync(readFileSync(this.path(hash)))
  }

  /** Compressed size on disk, 0 when missing */
  size(hash: string): number {
    try {
      return statSync(this.path(hash)).size
    }
    catch {
      return 0
    }
  }

  delete(hash: string): void {
    rmSync(this.path(hash), { force: true })
  }
}
