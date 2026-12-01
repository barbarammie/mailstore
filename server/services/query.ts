import { and, desc, eq, inArray, lt, or, sql, type SQL } from 'drizzle-orm'
import type { Db } from '../db/client'
import { accounts, attachments, labels, messageLabels, messages } from '../db/schema'
import { trashKindWhere, type TrashKind } from './trash'

export interface SearchFilters {
  text: string[]
  from: string[]
  to: string[]
  subject: string[]
  hasAttachment: boolean
  before?: number
  after?: number
}

const TOKEN = /(\w+):(?:"([^"]*)"|(\S+))|"([^"]*)"|(\S+)/g

function parseDate(value: string): number | undefined {
  const t = Date.parse(value.replaceAll('/', '-'))
  return Number.isNaN(t) ? undefined : t
}

/**
 * Gmail-like search syntax: free text, "exact phrases", from:, to:, subject:,
 * has:attachment, before:YYYY-MM-DD, after:YYYY-MM-DD.
 */
export function parseSearch(q: string): SearchFilters {
  const f: SearchFilters = { text: [], from: [], to: [], subject: [], hasAttachment: false }
  for (const m of q.matchAll(TOKEN)) {
    const [, op, quoted, bare, phrase, word] = m
    if (op) {
      const value = (quoted ?? bare ?? '').trim()
      if (!value) continue
      switch (op.toLowerCase()) {
        case 'from': f.from.push(value)
          break
        case 'to': case 'cc': f.to.push(value)
          break
        case 'subject': f.subject.push(value)
          break
        case 'has': if (/^attachments?$/i.test(value)) f.hasAttachment = true
          break
        case 'before': f.before = parseDate(value) ?? f.before
          break
        case 'after': f.after = parseDate(value) ?? f.after
          break
        default: f.text.push(`${op}:${value}`)
      }
    }
    else {
      const value = (phrase ?? word ?? '').trim()
      if (value) f.text.push(value)
    }
  }
  return f
}

function ftsPhrase(value: string, prefix: boolean) {
  return `"${value.replaceAll('"', '""')}"${prefix ? '*' : ''}`
}

/** FTS5 MATCH expression for the filters, or null when no full-text condition is needed */
export function ftsQuery(f: SearchFilters): string | null {
  const parts = [
    ...f.text.map(t => ftsPhrase(t, !t.includes(' '))),
    ...f.subject.map(t => `subject : ${ftsPhrase(t, !t.includes(' '))}`),
    ...f.to.map(t => `recipients : ${ftsPhrase(t, false)}`),
  ]
  return parts.length ? parts.join(' AND ') : null
}

export interface ListQuery {
  accountId?: number
  /** all = everything active; label = active with a Gmail label; trash = local Trash */
  folder: 'all' | 'label' | 'trash'
  label?: string
  /** Trash sub-filter */
  trash?: TrashKind
  q?: string
  /** Opaque keyset cursor from a previous page */
  cursor?: string
  limit?: number
}

function whereFor(query: ListQuery): SQL | undefined {
  const where: (SQL | undefined)[] = [eq(messages.state, query.folder === 'trash' ? 'trashed' : 'active')]
  if (query.accountId) where.push(eq(messages.accountId, query.accountId))
  if (query.folder === 'label' && query.label) {
    where.push(sql`exists (select 1 from ${messageLabels} where ${messageLabels.messageId} = ${messages.id} and ${messageLabels.labelId} = ${query.label})`)
  }
  if (query.folder === 'trash' && query.trash) where.push(trashKindWhere(query.trash))

  if (query.q?.trim()) {
    const f = parseSearch(query.q)
    const match = ftsQuery(f)
    if (match) where.push(sql`${messages.id} in (select rowid from messages_fts where messages_fts match ${match})`)
    for (const from of f.from) {
      const like = `%${from.toLowerCase()}%`
      where.push(or(sql`lower(${messages.fromAddress}) like ${like}`, sql`lower(${messages.fromName}) like ${like}`))
    }
    if (f.hasAttachment) where.push(eq(messages.hasAttachments, true))
    if (f.before !== undefined) where.push(lt(messages.date, f.before))
    if (f.after !== undefined) where.push(sql`${messages.date} >= ${f.after}`)
  }
  return and(...where)
}

function decodeCursor(cursor?: string): { date: number, id: number } | undefined {
  if (!cursor) return undefined
  const [date, id] = cursor.split('_').map(Number)
  return Number.isFinite(date) && Number.isFinite(id) ? { date: date!, id: id! } : undefined
}

/** Ids of all messages matching a folder/search (for "select all N matching"), newest first */
export function matchingIds(db: Db, query: Omit<ListQuery, 'cursor' | 'limit'>): number[] {
  return db.select({ id: messages.id }).from(messages).where(whereFor(query))
    .orderBy(desc(messages.internalDate), desc(messages.id)).all().map(r => r.id)
}

export function listMessages(db: Db, query: ListQuery) {
  const limit = Math.min(Math.max(query.limit ?? 50, 1), 500)
  const base = whereFor(query)
  const c = decodeCursor(query.cursor)
  const where = c
    ? and(base, or(lt(messages.internalDate, c.date), and(eq(messages.internalDate, c.date), lt(messages.id, c.id))))
    : base

  const rows = db.select({
    id: messages.id,
    accountId: messages.accountId,
    subject: messages.subject,
    fromName: messages.fromName,
    fromAddress: messages.fromAddress,
    date: messages.date,
    internalDate: messages.internalDate,
    snippet: messages.snippet,
    hasAttachments: messages.hasAttachments,
    size: messages.size,
    state: messages.state,
    gmailStatus: messages.gmailStatus,
    trashedAt: messages.trashedAt,
    goneAt: messages.goneAt,
    removedAt: messages.removedAt,
    blobHash: messages.blobHash,
  }).from(messages).where(where).orderBy(desc(messages.internalDate), desc(messages.id)).limit(limit + 1).all()

  const page = rows.slice(0, limit)
  const labelRows = page.length
    ? db.select().from(messageLabels).where(inArray(messageLabels.messageId, page.map(r => r.id))).all()
    : []
  const labelsById = new Map<number, string[]>()
  for (const l of labelRows) labelsById.set(l.messageId, [...(labelsById.get(l.messageId) ?? []), l.labelId])

  const last = page.at(-1)
  return {
    items: page.map(r => ({ ...r, labels: labelsById.get(r.id) ?? [] })),
    nextCursor: rows.length > limit && last ? `${last.internalDate}_${last.id}` : null,
    total: query.cursor ? null : db.select({ n: sql<number>`count(*)` }).from(messages).where(base).get()?.n ?? 0,
  }
}

export type MessageListItem = ReturnType<typeof listMessages>['items'][number]

/** Labels hidden from the folder tree (state is shown elsewhere or not archived) */
const HIDDEN = new Set(['UNREAD', 'TRASH', 'SPAM', 'DRAFT', 'CHAT'])
const SYSTEM_ORDER = ['INBOX', 'STARRED', 'IMPORTANT', 'SENT']
const SYSTEM_NAMES: Record<string, string> = {
  INBOX: 'Inbox',
  STARRED: 'Starred',
  IMPORTANT: 'Important',
  SENT: 'Sent',
  CATEGORY_PERSONAL: 'Personal',
  CATEGORY_SOCIAL: 'Social',
  CATEGORY_PROMOTIONS: 'Promotions',
  CATEGORY_UPDATES: 'Updates',
  CATEGORY_FORUMS: 'Forums',
}

/** Folder tree per account: system folders, categories, user labels, and the Trash counts. */
export function folderTree(db: Db) {
  const labelCounts = db.select({
    accountId: messages.accountId,
    labelId: messageLabels.labelId,
    n: sql<number>`count(*)`,
  }).from(messageLabels)
    .innerJoin(messages, eq(messages.id, messageLabels.messageId))
    .where(eq(messages.state, 'active'))
    .groupBy(messages.accountId, messageLabels.labelId).all()
  const countOf = new Map(labelCounts.map(r => [`${r.accountId}:${r.labelId}`, r.n]))

  const totals = db.select({
    accountId: messages.accountId,
    active: sql<number>`sum(${messages.state} = 'active')`,
    trash: sql<number>`sum(${messages.state} = 'trashed' and ${messages.gmailStatus} = 'trash' and ${messages.removedAt} is null)`,
    gone: sql<number>`sum(${messages.state} = 'trashed' and ${messages.gmailStatus} = 'gone' and ${messages.removedAt} is null)`,
    removed: sql<number>`sum(${messages.removedAt} is not null)`,
  }).from(messages).groupBy(messages.accountId).all()
  const totalOf = new Map(totals.map(t => [t.accountId, t]))

  const allLabels = db.select().from(labels).all()
  const accountRows = db.select({ id: accounts.id, email: accounts.email }).from(accounts).orderBy(accounts.email).all()

  return accountRows.map((a) => {
    const own = allLabels.filter(l => l.accountId === a.id && !HIDDEN.has(l.gmailId))
    const entry = (l: typeof own[number]) => ({
      id: l.gmailId,
      name: SYSTEM_NAMES[l.gmailId] ?? l.name,
      type: l.type,
      color: l.color,
      count: countOf.get(`${a.id}:${l.gmailId}`) ?? 0,
    })
    const system = own.filter(l => SYSTEM_ORDER.includes(l.gmailId))
      .sort((x, y) => SYSTEM_ORDER.indexOf(x.gmailId) - SYSTEM_ORDER.indexOf(y.gmailId)).map(entry)
    const categories = own.filter(l => l.gmailId.startsWith('CATEGORY_')).map(entry).filter(l => l.count > 0)
    const user = own.filter(l => l.type === 'user').map(entry).sort((x, y) => x.name.localeCompare(y.name))
    const t = totalOf.get(a.id)
    return {
      accountId: a.id,
      email: a.email,
      total: t?.active ?? 0,
      trash: { inGmailTrash: t?.trash ?? 0, gone: t?.gone ?? 0, removed: t?.removed ?? 0 },
      system,
      categories,
      user,
    }
  })
}

export function messageRow(db: Db, id: number) {
  const row = db.select().from(messages).where(eq(messages.id, id)).get()
  if (!row) return undefined
  return {
    ...row,
    labels: db.select({ id: messageLabels.labelId }).from(messageLabels).where(eq(messageLabels.messageId, id)).all().map(r => r.id),
    attachments: db.select().from(attachments).where(eq(attachments.messageId, id)).orderBy(attachments.partIndex).all(),
  }
}
