import { describe, expect, it } from 'vitest'
import { eq } from 'drizzle-orm'
import { messages, syncRuns } from '../../server/db/schema'
import { incrementalSync, initialSync, reconcile, SyncCancelledError } from '../../server/sync/engine'
import { isRunning, runSync, stopSync, SyncBusyError } from '../../server/sync/runner'
import { purge, restoreLocally } from '../../server/services/trash'
import { setup } from '../fixtures/setup'

describe('initial sync', () => {
  it('archives everything except spam and drafts and sets the history cursor', async () => {
    const t = setup()
    t.gmail.add('m1', ['INBOX', 'Label_1'])
    t.gmail.add('m2', ['SENT'])
    t.gmail.add('m3', ['TRASH'])
    t.gmail.add('spam', ['SPAM'])
    t.gmail.add('draft', ['DRAFT'])

    const stats = await initialSync(t.ctx)

    expect(stats.added).toBe(3)
    expect(t.message('m1')).toMatchObject({ state: 'active', gmailStatus: 'present', labels: ['INBOX', 'Label_1'], subject: 'Mail m1' })
    expect(t.message('m3')).toMatchObject({ state: 'trashed', gmailStatus: 'trash' })
    expect(t.message('spam')).toBeUndefined()
    expect(t.message('draft')).toBeUndefined()
    expect(t.blobs.get(t.message('m1')!.blobHash).toString()).toContain('Subject: Mail m1')
  })

  it('resumes without downloading messages twice', async () => {
    const t = setup()
    t.gmail.add('m1')
    await initialSync(t.ctx)
    t.gmail.add('m2')
    const before = t.gmail.calls.getMessage
    await initialSync(t.ctx)
    expect(t.gmail.calls.getMessage - before).toBe(1)
  })
})

describe('incremental sync: trash lifecycle', () => {
  async function synced() {
    const t = setup()
    t.gmail.add('m1')
    t.gmail.add('m2')
    await initialSync(t.ctx)
    return t
  }

  it('downloads new mail', async () => {
    const t = await synced()
    t.gmail.add('m3', ['INBOX'])
    expect(await incrementalSync(t.ctx)).toMatchObject({ added: 1 })
    expect(t.message('m3')).toMatchObject({ state: 'active', labels: ['INBOX'] })
  })

  it('moves mail trashed in Gmail to the local trash', async () => {
    const t = await synced()
    t.gmail.trash('m1')
    expect(await incrementalSync(t.ctx)).toMatchObject({ trashed: 1 })
    expect(t.message('m1')).toMatchObject({ state: 'trashed', gmailStatus: 'trash', trashedAt: expect.any(Number) })
  })

  it('restores mail taken out of Gmail trash', async () => {
    const t = await synced()
    t.gmail.trash('m1')
    await incrementalSync(t.ctx)
    t.gmail.untrash('m1')
    expect(await incrementalSync(t.ctx)).toMatchObject({ restored: 1 })
    expect(t.message('m1')).toMatchObject({ state: 'active', gmailStatus: 'present', trashedAt: null })
  })

  it('keeps mail that is permanently deleted from Gmail trash', async () => {
    const t = await synced()
    t.gmail.trash('m1')
    await incrementalSync(t.ctx)
    t.gmail.delete('m1')
    expect(await incrementalSync(t.ctx)).toMatchObject({ gone: 1 })
    const m = t.message('m1')!
    expect(m).toMatchObject({ state: 'trashed', gmailStatus: 'gone', goneAt: expect.any(Number) })
    expect(t.blobs.has(m.blobHash)).toBe(true)
  })

  it('trashes mail deleted forever without passing Gmail trash', async () => {
    const t = await synced()
    t.gmail.delete('m2')
    await incrementalSync(t.ctx)
    expect(t.message('m2')).toMatchObject({ state: 'trashed', gmailStatus: 'gone' })
  })

  it('skips mail that arrived and was deleted between two syncs', async () => {
    const t = await synced()
    t.gmail.add('m3')
    t.gmail.delete('m3')
    await incrementalSync(t.ctx)
    expect(t.message('m3')).toBeUndefined()
  })

  it('tracks label changes', async () => {
    const t = await synced()
    t.gmail.addLabels('m1', ['Label_1'])
    t.gmail.removeLabels('m1', ['INBOX'])
    await incrementalSync(t.ctx)
    expect(t.message('m1')!.labels).toEqual(['Label_1'])
  })

  it('fetches mail moved out of spam and ignores new spam', async () => {
    const t = await synced()
    t.gmail.add('s1', ['SPAM'])
    await incrementalSync(t.ctx)
    expect(t.message('s1')).toBeUndefined()
    t.gmail.removeLabels('s1', ['SPAM'])
    t.gmail.addLabels('s1', ['INBOX'])
    await incrementalSync(t.ctx)
    expect(t.message('s1')).toMatchObject({ state: 'active', labels: ['INBOX'] })
  })

  it('keeps a locally restored message active whatever Gmail does', async () => {
    const t = await synced()
    t.gmail.trash('m1')
    await incrementalSync(t.ctx)
    restoreLocally(t.db, [t.message('m1')!.id])
    t.gmail.delete('m1')
    await incrementalSync(t.ctx)
    expect(t.message('m1')).toMatchObject({ state: 'active', gmailStatus: 'gone', restoredAt: expect.any(Number) })
  })
})

describe('reconcile', () => {
  it('detects trash, untrash and deletes without history', async () => {
    const t = setup()
    for (const id of ['a', 'b', 'c', 'd']) t.gmail.add(id)
    await initialSync(t.ctx)
    t.gmail.trash('d')
    await incrementalSync(t.ctx)

    t.gmail.trash('a')
    t.gmail.delete('b')
    t.gmail.untrash('d')
    t.gmail.add('e')
    t.gmail.expireHistory()

    const stats = await reconcile(t.ctx, { download: true, refreshLabels: false })
    expect(stats).toMatchObject({ trashed: 1, gone: 1, restored: 1, added: 1 })
    expect(t.message('a')).toMatchObject({ state: 'trashed', gmailStatus: 'trash' })
    expect(t.message('b')).toMatchObject({ state: 'trashed', gmailStatus: 'gone' })
    expect(t.message('c')).toMatchObject({ state: 'active' })
    expect(t.message('d')).toMatchObject({ state: 'active', gmailStatus: 'present' })
    expect(t.message('e')).toMatchObject({ state: 'active' })
  })

  it('refreshes labels when asked', async () => {
    const t = setup()
    t.gmail.add('a', ['INBOX'])
    await initialSync(t.ctx)
    t.gmail.messages.get('a')!.labels = new Set(['Label_1'])
    await reconcile(t.ctx, { download: true, refreshLabels: false })
    expect(t.message('a')!.labels).toEqual(['INBOX'])
    await reconcile(t.ctx, { download: true, refreshLabels: true })
    expect(t.message('a')!.labels).toEqual(['Label_1'])
  })

  it('refuses to mark everything deleted when Gmail returns nothing', async () => {
    const t = setup()
    t.gmail.add('a')
    await initialSync(t.ctx)
    t.gmail.messages.clear()
    await expect(reconcile(t.ctx, { download: true, refreshLabels: false })).rejects.toThrow(/refusing/)
    expect(t.message('a')).toMatchObject({ state: 'active' })
  })
})

describe('runner', () => {
  it('chooses initial, incremental, reconcile on expiry, and records runs', async () => {
    const t = setup()
    t.gmail.add('a')
    await runSync(t.deps, t.accountId, 'auto')
    t.gmail.add('b')
    await runSync(t.deps, t.accountId, 'auto')
    t.gmail.delete('a')
    t.gmail.expireHistory()
    await runSync(t.deps, t.accountId, 'auto')
    t.advance(8 * 86_400_000)
    await runSync(t.deps, t.accountId, 'auto')

    const runs = t.db.select().from(syncRuns).all()
    expect(runs.map(r => [r.kind, r.status])).toEqual([
      ['initial', 'ok'], ['incremental', 'ok'], ['reconcile', 'ok'], ['reconcile', 'ok'],
    ])
    expect(runs[2]).toMatchObject({ gone: 1 })
    expect(t.message('a')).toMatchObject({ gmailStatus: 'gone' })
  })

  it('does not run two syncs for one account at once', async () => {
    const t = setup()
    t.gmail.add('a')
    const first = runSync(t.deps, t.accountId, 'auto')
    await expect(runSync(t.deps, t.accountId, 'auto')).rejects.toBeInstanceOf(SyncBusyError)
    await first
  })

  it('stops a running sync on request, keeps what was stored, and resumes later', async () => {
    const t = setup()
    for (let i = 0; i < 30; i++) t.gmail.add(`m${i}`)
    const getMessage = t.gmail.getMessage.bind(t.gmail)
    let fetched = 0
    t.gmail.getMessage = async (id) => {
      if (++fetched === 5) stopSync(t.accountId)
      return getMessage(id)
    }

    await expect(runSync(t.deps, t.accountId, 'auto')).rejects.toBeInstanceOf(SyncCancelledError)
    const run = t.db.select().from(syncRuns).get()!
    expect(run).toMatchObject({ status: 'cancelled' })
    const stored = t.db.select().from(messages).all().length
    expect(stored).toBeGreaterThan(0)
    expect(stored).toBeLessThan(30)
    expect(isRunning(t.accountId)).toBe(false)
    expect(stopSync(t.accountId)).toBe(false)

    await runSync(t.deps, t.accountId, 'auto')
    expect(t.db.select().from(messages).all()).toHaveLength(30)
  })

  it('records failures on the run and the account', async () => {
    const t = setup()
    t.gmail.listIds = async () => {
      throw new Error('boom')
    }
    await expect(runSync(t.deps, t.accountId, 'auto')).rejects.toThrow('boom')
    expect(t.db.select().from(syncRuns).get()).toMatchObject({ status: 'error', error: 'boom' })
  })
})

describe('purge', () => {
  it('deletes messages, index entries and unreferenced blobs', async () => {
    const t = setup()
    t.gmail.add('a')
    await initialSync(t.ctx)
    const m = t.message('a')!
    expect(purge(t.db, t.blobs, [m.id])).toBe(1)
    expect(t.db.select().from(messages).where(eq(messages.id, m.id)).get()).toBeUndefined()
    expect(t.blobs.has(m.blobHash)).toBe(false)
  })
})
