import { describe, expect, it } from 'vitest'
import { accounts, syncRuns } from '../../server/db/schema'
import { apiIdFromImap, ImapAuthError, ImapLimitError, importViaImap, isImapLimitResponse, labelIdsFromImap, type ImapFolderKind, type ImapMessageMeta, type ImapSource } from '../../server/sync/imap'
import { runSync } from '../../server/sync/runner'
import type { FakeGmail } from '../fixtures/fake-provider'
import { setup } from '../fixtures/setup'

const IMAP_NAMES: Record<string, string> = { INBOX: '\\Inbox', SENT: '\\Sent', IMPORTANT: '\\Important', DRAFT: '\\Draft', Label_1: 'Receipts' }

/** Gmail IMAP view of a FakeGmail mailbox: All Mail (no trash/spam) and Trash */
class FakeImap implements ImapSource {
  closed = 0
  fetched = 0
  constructor(private gmail: FakeGmail) {}

  private metas(kind: ImapFolderKind): ImapMessageMeta[] {
    return [...this.gmail.messages].filter(([, m]) => (kind === 'trash') === m.labels.has('TRASH') && !m.labels.has('SPAM'))
      .map(([id, m], i) => ({
        uid: i + 1,
        emailId: BigInt(`0x${id}`).toString(),
        threadId: BigInt(`0x${id}`).toString(),
        gmailLabels: [...m.labels].map(l => IMAP_NAMES[l]).filter((l): l is string => !!l),
        flags: [...(m.labels.has('UNREAD') ? [] : ['\\Seen']), ...(m.labels.has('STARRED') ? ['\\Flagged'] : [])],
        internalDate: m.internalDate,
        size: m.raw.length,
      }))
  }

  async folders() {
    return [{ path: '[Gmail]/All Mail', kind: 'all' as const }, { path: '[Gmail]/Trash', kind: 'trash' as const }]
  }

  async list(path: string) {
    return this.metas(path.endsWith('Trash') ? 'trash' : 'all')
  }

  async fetchRaw(path: string, uids: number[], onMessage: (meta: ImapMessageMeta, raw: Buffer) => Promise<void>) {
    for (const meta of this.metas(path.endsWith('Trash') ? 'trash' : 'all').filter(m => uids.includes(m.uid))) {
      this.fetched++
      const id = BigInt(meta.emailId).toString(16)
      await onMessage(meta, this.gmail.messages.get(id)!.raw)
    }
  }

  async close() {
    this.closed++
  }
}

function mailbox() {
  const t = setup()
  t.gmail.add('18c0000000000001', ['INBOX', 'UNREAD', 'Label_1'])
  t.gmail.add('18c0000000000002', ['SENT'])
  t.gmail.add('18c0000000000003', ['TRASH'])
  t.gmail.add('18c0000000000004', ['DRAFT'])
  t.gmail.add('18c0000000000005', ['SPAM'])
  t.gmail.add('18c0000000000006', ['INBOX', 'STARRED', 'CATEGORY_PROMOTIONS'])
  return t
}

describe('IMAP id and label mapping', () => {
  it('converts Gmail IMAP ids to API ids', () => {
    // 0x18c34c7645268041 = 1784353948218851393
    expect(apiIdFromImap('1784353948218851393')).toBe('18c34c7645268041')
    expect(() => apiIdFromImap('abc')).toThrow(/Gmail/)
  })

  it('maps system labels, user labels, flags and the trash folder', () => {
    const byName = new Map([['Receipts', 'Label_1'], ['receipts', 'Label_1']])
    expect(labelIdsFromImap({ gmailLabels: ['\\Inbox', '\\Important', 'Receipts', 'Unknown'], flags: ['\\Seen'] }, 'all', byName).sort())
      .toEqual(['IMPORTANT', 'INBOX', 'Label_1'])
    expect(labelIdsFromImap({ gmailLabels: [], flags: ['\\Flagged'] }, 'trash', byName).sort())
      .toEqual(['STARRED', 'TRASH', 'UNREAD'])
  })
})

describe('IMAP import', () => {
  it('imports mail and trash with the API ids and labels, skipping drafts and spam', async () => {
    const t = mailbox()
    const stats = await importViaImap(t.ctx, new FakeImap(t.gmail))

    expect(stats).toMatchObject({ added: 4, processed: 4, total: 4 })
    expect(t.message('18c0000000000001')).toMatchObject({ state: 'active', labels: ['INBOX', 'Label_1', 'UNREAD'], threadId: '18c0000000000001', snippet: 'Body text' })
    expect(t.message('18c0000000000003')).toMatchObject({ state: 'trashed', gmailStatus: 'trash' })
    expect(t.message('18c0000000000004')).toBeUndefined()
    expect(t.message('18c0000000000005')).toBeUndefined()
    // Categories are not available over IMAP
    expect(t.message('18c0000000000006')!.labels).toEqual(['INBOX', 'STARRED'])
  })

  it('skips messages that are already archived', async () => {
    const t = mailbox()
    const imap = new FakeImap(t.gmail)
    await importViaImap(t.ctx, imap)
    const again = await importViaImap(t.ctx, imap)
    expect(again).toMatchObject({ added: 0, total: 0 })
    expect(imap.fetched).toBe(4)
  })

  it('runs as an import run: IMAP first, then an API reconcile that downloads nothing', async () => {
    const t = mailbox()
    const imap = new FakeImap(t.gmail)
    await runSync(t.deps, t.accountId, 'import', { imap })

    expect(t.gmail.calls.getMessage).toBe(0)
    expect(imap.closed).toBeGreaterThan(0)
    expect(t.db.select().from(syncRuns).get()).toMatchObject({ kind: 'import', status: 'ok', added: 4 })

    // From here on the normal API sync takes over
    t.gmail.add('18c0000000000007')
    t.gmail.trash('18c0000000000001')
    expect(await runSync(t.deps, t.accountId, 'auto')).toMatchObject({ added: 1, trashed: 1 })
  })

  it('uses a stored app password for the first sync, reconcile and full sync, not for normal syncs', async () => {
    const t = mailbox()
    let connects = 0
    t.deps.imapFor = () => Object.assign(new FakeImap(t.gmail), { connect: async () => void connects++ })

    await runSync(t.deps, t.accountId, 'auto')
    expect(t.db.select().from(syncRuns).get()).toMatchObject({ kind: 'initial', status: 'ok', added: 4 })
    expect(t.gmail.calls.getMessage).toBe(0)
    expect(connects).toBe(1)

    t.gmail.add('18c0000000000007')
    await runSync(t.deps, t.accountId, 'auto')
    expect(connects).toBe(1)
    expect(t.gmail.calls.getMessage).toBe(1)

    t.gmail.add('18c0000000000008')
    await runSync(t.deps, t.accountId, 'full')
    expect(connects).toBe(2)
    expect(t.gmail.calls.getMessage).toBe(1)
    expect(t.message('18c0000000000008')).toBeDefined()
  })

  it('removes a stored app password that Gmail rejects and continues through the API', async () => {
    const t = mailbox()
    t.db.update(accounts).set({ imapPasswordEnc: 'stored' }).run()
    t.deps.imapFor = () => Object.assign(new FakeImap(t.gmail), {
      connect: async () => {
        throw new ImapAuthError()
      },
    })

    await runSync(t.deps, t.accountId, 'auto')
    expect(t.db.select().from(syncRuns).get()).toMatchObject({ status: 'ok', added: 4, error: expect.stringMatching(/rejected the stored app password/) })
    expect(t.db.select().from(accounts).get()!.imapPasswordEnc).toBeNull()
    expect(t.gmail.calls.getMessage).toBeGreaterThan(0)
  })

  it('recognises Gmail\'s limit responses', () => {
    expect(isImapLimitResponse({ responseText: '[ALERT] Account exceeded command or bandwidth limits. (Failure)' })).toBe(true)
    expect(isImapLimitResponse({ message: 'Too many simultaneous connections. (Failure)' })).toBe(true)
    expect(isImapLimitResponse({ responseText: 'Invalid credentials (Failure)' })).toBe(false)
  })

  /** FakeImap that hits Gmail's daily limit after `after` messages */
  function limitedImap(gmail: FakeGmail, after: number) {
    const imap = new FakeImap(gmail)
    const fetchRaw = imap.fetchRaw.bind(imap)
    imap.fetchRaw = (path, uids, onMessage) => fetchRaw(path, uids, async (meta, raw) => {
      if (imap.fetched > after) throw new ImapLimitError()
      await onMessage(meta, raw)
    })
    return imap
  }

  it('a Fast import that hits the daily limit keeps what it got and says to continue tomorrow', async () => {
    const t = mailbox()
    await expect(runSync(t.deps, t.accountId, 'import', { imap: limitedImap(t.gmail, 2) })).rejects.toBeInstanceOf(ImapLimitError)
    expect(t.db.select().from(syncRuns).get()).toMatchObject({ kind: 'import', status: 'error', error: expect.stringMatching(/daily IMAP download limit.*tomorrow/) })
    expect(t.message('18c0000000000001')).toBeDefined()
    expect(t.message('18c0000000000006')).toBeUndefined()

    // The next import continues with what is missing
    const imap = new FakeImap(t.gmail)
    await runSync(t.deps, t.accountId, 'import', { imap })
    expect(imap.fetched).toBe(2)
    expect(t.gmail.calls.getMessage).toBe(0)
  })

  it('an automatic sync continues through the API when IMAP hits the limit', async () => {
    const t = mailbox()
    t.deps.imapFor = () => limitedImap(t.gmail, 2)
    await runSync(t.deps, t.accountId, 'auto')
    expect(t.db.select().from(syncRuns).get()).toMatchObject({ kind: 'initial', status: 'ok', added: 4, error: expect.stringMatching(/IMAP stopped.*continued through the API/) })
    expect(t.gmail.calls.getMessage).toBe(2)
    expect(t.message('18c0000000000006')).toBeDefined()
  })

  it('closes the connection when the import fails', async () => {
    const t = mailbox()
    const imap = new FakeImap(t.gmail)
    imap.list = async () => {
      throw new Error('[ALERT] Account exceeded bandwidth limits')
    }
    await expect(runSync(t.deps, t.accountId, 'import', { imap })).rejects.toThrow(/bandwidth/)
    expect(imap.closed).toBe(1)
    expect(t.db.select().from(syncRuns).get()).toMatchObject({ kind: 'import', status: 'error' })
  })
})
