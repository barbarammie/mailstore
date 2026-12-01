import { describe, expect, it } from 'vitest'
import { applyBulk, resolveSelection } from '../../server/services/bulk'
import { folderTree, listMessages } from '../../server/services/query'
import { incrementalSync, initialSync, reconcile } from '../../server/sync/engine'
import { rawMail } from '../fixtures/fake-provider'
import { setup } from '../fixtures/setup'

async function archive() {
  const t = setup()
  t.gmail.add('a', ['INBOX'], rawMail({ subject: 'Invoice 1' }))
  t.gmail.add('b', ['INBOX'], rawMail({ subject: 'Invoice 2' }))
  t.gmail.add('c', ['INBOX'], rawMail({ subject: 'Holiday' }))
  t.gmail.add('d', ['TRASH'], rawMail({ subject: 'Old' }))
  await initialSync(t.ctx)
  const id = (gmailId: string) => t.message(gmailId)!.id
  return { ...t, id }
}

const subjects = (r: ReturnType<typeof listMessages>) => r.items.map(i => i.subject).sort()

describe('moving messages to the local Trash', () => {
  it('moves them to "Removed by you" and back', async () => {
    const t = await archive()
    expect(applyBulk(t.db, t.blobs, 'trash', [t.id('a'), t.id('b')])).toBe(2)

    expect(subjects(listMessages(t.db, { folder: 'all' }))).toEqual(['Holiday'])
    expect(subjects(listMessages(t.db, { folder: 'trash', trash: 'removed' }))).toEqual(['Invoice 1', 'Invoice 2'])
    expect(subjects(listMessages(t.db, { folder: 'trash', trash: 'trash' }))).toEqual(['Old'])
    expect(folderTree(t.db)[0]!.trash).toEqual({ inGmailTrash: 1, gone: 0, removed: 2 })

    expect(applyBulk(t.db, t.blobs, 'restore', [t.id('a')])).toBe(1)
    expect(t.message('a')).toMatchObject({ state: 'active', removedAt: null })
  })

  it('stays removed whatever Gmail does', async () => {
    const t = await archive()
    applyBulk(t.db, t.blobs, 'trash', [t.id('a'), t.id('b')])
    t.gmail.trash('a')
    t.gmail.untrash('a')
    t.gmail.delete('b')
    await incrementalSync(t.ctx)
    await reconcile(t.ctx, { download: true, refreshLabels: false })
    expect(t.message('a')).toMatchObject({ state: 'trashed', gmailStatus: 'present' })
    expect(t.message('b')).toMatchObject({ state: 'trashed', gmailStatus: 'gone' })
    // A message removed by you is listed there, not under "Gone from Gmail"
    expect(listMessages(t.db, { folder: 'trash', trash: 'gone' }).items).toHaveLength(0)
  })

  it('ignores messages that are already in the Trash', async () => {
    const t = await archive()
    expect(applyBulk(t.db, t.blobs, 'trash', [t.id('d')])).toBe(0)
    expect(t.message('d')).toMatchObject({ removedAt: null })
  })
})

describe('bulk delete forever and selection by query', () => {
  it('only deletes messages that are in the Trash', async () => {
    const t = await archive()
    expect(applyBulk(t.db, t.blobs, 'purge', [t.id('a'), t.id('d')])).toBe(1)
    expect(t.message('a')).toBeDefined()
    expect(t.message('d')).toBeUndefined()
  })

  it('selects everything matching a search or folder', async () => {
    const t = await archive()
    const ids = resolveSelection(t.db, { query: { folder: 'all', q: 'invoice' } })
    expect(ids.sort()).toEqual([t.id('a'), t.id('b')].sort())
    applyBulk(t.db, t.blobs, 'trash', ids)
    const removed = resolveSelection(t.db, { query: { folder: 'trash', trash: 'removed' } })
    expect(applyBulk(t.db, t.blobs, 'purge', removed)).toBe(2)
    expect(listMessages(t.db, { folder: 'all' }).total).toBe(1)
  })
})
