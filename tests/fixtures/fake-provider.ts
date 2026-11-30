import { HistoryExpiredError, type HistoryEvent, type MailProvider, type RemoteLabel, type RemoteMessage } from '../../server/sync/provider'

export function rawMail(opts: { subject?: string, from?: string, to?: string, body?: string, date?: string, attachment?: string } = {}): Buffer {
  const headers = [
    `From: ${opts.from ?? 'Alice Example <alice@example.com>'}`,
    `To: ${opts.to ?? 'Bob <bob@example.com>'}`,
    `Subject: ${opts.subject ?? 'Hello'}`,
    `Date: ${opts.date ?? 'Tue, 01 Sep 2026 10:00:00 +0000'}`,
    `Message-ID: <${Math.random().toString(36).slice(2)}@example.com>`,
    'MIME-Version: 1.0',
  ]
  if (!opts.attachment) {
    return Buffer.from([...headers, 'Content-Type: text/plain; charset=utf-8', '', opts.body ?? 'Body text', ''].join('\r\n'))
  }
  return Buffer.from([
    ...headers,
    'Content-Type: multipart/mixed; boundary="b1"',
    '',
    '--b1',
    'Content-Type: text/plain; charset=utf-8',
    '',
    opts.body ?? 'Body text',
    '--b1',
    `Content-Type: text/plain; name="${opts.attachment}"`,
    `Content-Disposition: attachment; filename="${opts.attachment}"`,
    '',
    'attachment content',
    '--b1--',
    '',
  ].join('\r\n'))
}

interface FakeMessage {
  labels: Set<string>
  raw: Buffer
  internalDate: number
}

/** In-memory Gmail mailbox with a change history, for driving the sync engine in tests. */
export class FakeGmail implements MailProvider {
  messages = new Map<string, FakeMessage>()
  log: { historyId: number, event: HistoryEvent }[] = []
  historyId = 100
  /** History ids at or below this are "expired" */
  expiredBefore = 0
  calls = { getMessage: 0, getLabelIds: 0, history: 0, listIds: 0 }
  labels: RemoteLabel[] = [
    { id: 'INBOX', name: 'INBOX', type: 'system', color: null },
    { id: 'SENT', name: 'SENT', type: 'system', color: null },
    { id: 'TRASH', name: 'TRASH', type: 'system', color: null },
    { id: 'SPAM', name: 'SPAM', type: 'system', color: null },
    { id: 'DRAFT', name: 'DRAFT', type: 'system', color: null },
    { id: 'Label_1', name: 'Receipts', type: 'user', color: '#16a766' },
  ]

  private record(event: HistoryEvent) {
    this.historyId++
    this.log.push({ historyId: this.historyId, event })
  }

  add(id: string, labels: string[] = ['INBOX'], raw = rawMail({ subject: `Mail ${id}` }), internalDate = 1_780_000_000_000 + this.messages.size) {
    this.messages.set(id, { labels: new Set(labels), raw, internalDate })
    this.record({ type: 'added', id, labelIds: labels })
  }

  addLabels(id: string, labels: string[]) {
    const m = this.messages.get(id)!
    for (const l of labels) m.labels.add(l)
    this.record({ type: 'labelsAdded', id, labelIds: labels })
  }

  removeLabels(id: string, labels: string[]) {
    const m = this.messages.get(id)!
    for (const l of labels) m.labels.delete(l)
    this.record({ type: 'labelsRemoved', id, labelIds: labels })
  }

  trash(id: string) {
    this.addLabels(id, ['TRASH'])
  }

  untrash(id: string) {
    this.removeLabels(id, ['TRASH'])
  }

  delete(id: string) {
    this.messages.delete(id)
    this.record({ type: 'deleted', id })
  }

  /** Simulates Gmail dropping old history (normally after about a week) */
  expireHistory() {
    this.expiredBefore = this.historyId
  }

  async getProfile() {
    return { email: 'me@example.com', historyId: String(this.historyId) }
  }

  async listLabels() {
    return this.labels
  }

  async listIds(opts: { labelId?: string } = {}) {
    this.calls.listIds++
    return [...this.messages].filter(([, m]) => !opts.labelId || m.labels.has(opts.labelId)).map(([id]) => id)
  }

  async getMessage(id: string): Promise<RemoteMessage | null> {
    this.calls.getMessage++
    const m = this.messages.get(id)
    if (!m) return null
    return { id, threadId: `t-${id}`, labelIds: [...m.labels], internalDate: m.internalDate, snippet: `snippet ${id}`, sizeEstimate: m.raw.length, raw: m.raw }
  }

  async getLabelIds(id: string) {
    this.calls.getLabelIds++
    const m = this.messages.get(id)
    return m ? [...m.labels] : null
  }

  async history(startHistoryId: string) {
    this.calls.history++
    const start = Number(startHistoryId)
    if (start < this.expiredBefore) throw new HistoryExpiredError()
    return {
      events: this.log.filter(e => e.historyId > start).map(e => e.event),
      historyId: String(this.historyId),
    }
  }
}
