import { describe, expect, it } from 'vitest'
import { initialSync, incrementalSync } from '../../server/sync/engine'
import { folderTree, listMessages } from '../../server/services/query'
import { mboxStream } from '../../server/services/export'
import { renderMessage } from '../../server/services/render'
import { rawMail } from '../fixtures/fake-provider'
import { setup } from '../fixtures/setup'

async function archive() {
  const t = setup()
  t.gmail.add('m1', ['INBOX'], rawMail({ subject: 'Invoice October', from: 'Shop <billing@shop.example>', body: 'Your total is 42 euro' }))
  t.gmail.add('m2', ['INBOX', 'Label_1'], rawMail({ subject: 'Holiday plans', from: 'Carol <carol@example.org>', body: 'Café in Zürich?', date: 'Mon, 01 Jun 2026 10:00:00 +0000' }))
  t.gmail.add('m3', ['SENT'], rawMail({ subject: 'Report', to: 'Dave <dave@corp.example>', body: 'See attached', attachment: 'report.txt' }))
  t.gmail.add('m4', ['INBOX'], rawMail({ subject: 'Old news', body: 'From the archive\nFrom here on' }))
  await initialSync(t.ctx)
  t.gmail.trash('m4')
  await incrementalSync(t.ctx)
  return t
}

const subjects = (r: ReturnType<typeof listMessages>) => r.items.map(i => i.subject).sort()

describe('listing and search', () => {
  it('lists active mail per folder and the trash separately', async () => {
    const t = await archive()
    expect(subjects(listMessages(t.db, { folder: 'all' }))).toEqual(['Holiday plans', 'Invoice October', 'Report'])
    expect(subjects(listMessages(t.db, { folder: 'label', label: 'INBOX', accountId: t.accountId }))).toEqual(['Holiday plans', 'Invoice October'])
    expect(subjects(listMessages(t.db, { folder: 'trash' }))).toEqual(['Old news'])
    expect(listMessages(t.db, { folder: 'trash', trash: 'gone' }).items).toHaveLength(0)
  })

  it('searches body, subject, sender, recipients, attachments and dates', async () => {
    const t = await archive()
    const search = (q: string) => subjects(listMessages(t.db, { folder: 'all', q }))
    expect(search('total')).toEqual(['Invoice October'])
    expect(search('invo')).toEqual(['Invoice October'])
    expect(search('cafe zurich')).toEqual(['Holiday plans'])
    expect(search('subject:report')).toEqual(['Report'])
    expect(search('from:carol')).toEqual(['Holiday plans'])
    expect(search('to:dave@corp.example')).toEqual(['Report'])
    expect(search('has:attachment')).toEqual(['Report'])
    expect(search('before:2026-08-01')).toEqual(['Holiday plans'])
    expect(search('"see attached"')).toEqual(['Report'])
    expect(search('it\'s "unbalanced')).toEqual([])
  })

  it('pages with a keyset cursor', async () => {
    const t = await archive()
    const first = listMessages(t.db, { folder: 'all', limit: 2 })
    expect(first.total).toBe(3)
    const second = listMessages(t.db, { folder: 'all', limit: 2, cursor: first.nextCursor! })
    expect(second.nextCursor).toBeNull()
    expect([...first.items, ...second.items].map(i => i.id)).toHaveLength(3)
  })

  it('builds the folder tree with counts', async () => {
    const t = await archive()
    const [tree] = folderTree(t.db)
    expect(tree).toMatchObject({ total: 3, trash: { inGmailTrash: 1, gone: 0 } })
    expect(tree!.system.map(l => [l.name, l.count])).toEqual([['Inbox', 2], ['Sent', 1]])
    expect(tree!.user).toEqual([{ id: 'Label_1', name: 'Receipts', type: 'user', color: '#16a766', count: 1 }])
  })
})

describe('export and rendering', () => {
  it('exports mboxrd with escaped From lines', async () => {
    const t = await archive()
    const chunks: Buffer[] = []
    for await (const c of mboxStream(t.db, t.blobs, { folder: 'trash' })) chunks.push(c as Buffer)
    const mbox = Buffer.concat(chunks).toString()
    expect(mbox).toMatch(/^From alice@example\.com \w{3} \w{3} [ \d]\d \d\d:\d\d:\d\d \d{4}\n/)
    expect(mbox).toContain('\n>From the archive')
    expect(mbox).toContain('\n>From here on')
  })

  it('renders plain text mail as HTML', async () => {
    const out = await renderMessage(rawMail({ body: 'Hello <world>' }), 1)
    expect(out.html).toContain('Hello &lt;world&gt;')
    expect(out.headers.find(h => h.key === 'subject')?.value).toBe('Hello')
  })
})
