import { ImapFlow } from 'imapflow'
import { and, eq } from 'drizzle-orm'
import { labels as labelsTable, messages } from '../db/schema'
import { ingestMessage } from '../services/ingest'
import { emptyStats, syncLabels, type SyncContext, type SyncStats } from './engine'
import { isSkipped } from './provider'

/**
 * Fast first import over IMAP. Gmail's IMAP has no per-minute quota (only a daily bandwidth
 * cap), so it downloads a mailbox much faster than the API. Gmail exposes the same message ids
 * over IMAP (X-GM-MSGID, decimal) as over the API (hexadecimal), so imported messages are the
 * same records the API sync works with afterwards.
 *
 * The connection is strictly read-only: folders are opened with EXAMINE and messages are read
 * with BODY.PEEK, so nothing in Gmail changes (not even the read state). The app password is
 * only held in memory for the duration of the import.
 */

export type ImapFolderKind = 'all' | 'trash'

export interface ImapMessageMeta {
  uid: number
  /** X-GM-MSGID as decimal string */
  emailId: string
  /** X-GM-THRID as decimal string */
  threadId: string | null
  /** X-GM-LABELS, e.g. \Inbox, \Sent, "Receipts" */
  gmailLabels: string[]
  flags: string[]
  internalDate: number
  size: number
}

/** The IMAP operations the importer needs; implemented with imapflow, faked in tests. */
export interface ImapSource {
  /** Logs in; throws ImapAuthError when the credentials are rejected */
  connect?(): Promise<void>
  folders(): Promise<{ path: string, kind: ImapFolderKind }[]>
  list(path: string): Promise<ImapMessageMeta[]>
  fetchRaw(path: string, uids: number[], onMessage: (meta: ImapMessageMeta, raw: Buffer) => Promise<void>): Promise<void>
  close(): Promise<void>
}

/** Gmail refused the login: wrong, revoked or deleted app password */
export class ImapAuthError extends Error {
  constructor(options?: ErrorOptions) {
    super('Gmail rejected the login. Check that you used an app password (not your normal password) for this account.', options)
  }
}

/** Gmail's IMAP limits were hit: the daily download bandwidth (~2.5 GB) or too many connections */
export class ImapLimitError extends Error {
  constructor(options?: ErrorOptions) {
    super('Gmail\'s daily IMAP download limit (about 2.5 GB per day) has been reached. Everything imported so far is kept; run Fast import again tomorrow to continue.', options)
  }
}

/** Recognises Gmail's limit responses, e.g. "[ALERT] Account exceeded command or bandwidth limits" */
export function isImapLimitResponse(err: unknown): boolean {
  const e = err as { responseText?: string, message?: string, serverResponseCode?: string }
  const text = `${e?.serverResponseCode ?? ''} ${e?.responseText ?? ''} ${e?.message ?? ''}`
  return /bandwidth|exceeded|overquota|too many simultaneous/i.test(text)
}

/** Translates imapflow errors into the errors the runner understands */
function translate(err: unknown): unknown {
  if (err instanceof ImapAuthError || err instanceof ImapLimitError) return err
  if ((err as { authenticationFailed?: boolean })?.authenticationFailed) return new ImapAuthError({ cause: err })
  if (isImapLimitResponse(err)) return new ImapLimitError({ cause: err })
  return err
}

/** Gmail's IMAP message/thread id (decimal) to the API's id (hexadecimal) */
export function apiIdFromImap(decimal: string): string {
  if (!/^\d+$/.test(decimal)) throw new Error(`Unexpected IMAP message id "${decimal}"; is this a Gmail account?`)
  return BigInt(decimal).toString(16)
}

const SYSTEM_LABELS: Record<string, string> = {
  '\\inbox': 'INBOX',
  '\\sent': 'SENT',
  '\\important': 'IMPORTANT',
  '\\starred': 'STARRED',
  '\\draft': 'DRAFT',
  '\\drafts': 'DRAFT',
  '\\spam': 'SPAM',
  '\\junk': 'SPAM',
  '\\trash': 'TRASH',
}

/**
 * Translates IMAP labels and flags to Gmail API label ids. User labels are matched by name
 * against the labels synced through the API; Gmail categories are not exposed over IMAP.
 */
export function labelIdsFromImap(meta: Pick<ImapMessageMeta, 'gmailLabels' | 'flags'>, folder: ImapFolderKind, labelsByName: Map<string, string>): string[] {
  const ids = new Set<string>()
  for (const label of meta.gmailLabels) {
    const system = SYSTEM_LABELS[label.toLowerCase()]
    if (system) ids.add(system)
    else {
      const id = labelsByName.get(label) ?? labelsByName.get(label.toLowerCase())
      if (id) ids.add(id)
    }
  }
  const flags = new Set(meta.flags.map(f => f.toLowerCase()))
  if (!flags.has('\\seen')) ids.add('UNREAD')
  if (flags.has('\\flagged')) ids.add('STARRED')
  if (flags.has('\\draft')) ids.add('DRAFT')
  if (folder === 'trash') ids.add('TRASH')
  return [...ids]
}

const BATCH = 50

/**
 * Downloads every message that is not archived yet from All Mail and Trash.
 * Labels are mirrored through the API first so user labels can be matched by name.
 * The caller runs an API reconcile afterwards to set the history cursor.
 */
export async function importViaImap(ctx: SyncContext, source: ImapSource, stats: SyncStats = emptyStats()): Promise<SyncStats> {
  await syncLabels(ctx)
  const labelsByName = new Map<string, string>()
  for (const l of ctx.db.select().from(labelsTable).where(eq(labelsTable.accountId, ctx.accountId)).all()) {
    labelsByName.set(l.name, l.gmailId)
    labelsByName.set(l.name.toLowerCase(), l.gmailId)
  }
  const exists = (gmailId: string) => !!ctx.db.select({ id: messages.id }).from(messages)
    .where(and(eq(messages.accountId, ctx.accountId), eq(messages.gmailId, gmailId))).get()

  // First list everything (cheap), so progress has a total and existing messages are skipped
  const plan: { path: string, kind: ImapFolderKind, uids: number[] }[] = []
  for (const folder of await source.folders()) {
    const metas = await source.list(folder.path)
    const uids = metas.filter((m) => {
      const labelIds = labelIdsFromImap(m, folder.kind, labelsByName)
      return !isSkipped(labelIds) && !exists(apiIdFromImap(m.emailId))
    }).map(m => m.uid)
    plan.push({ ...folder, uids })
  }
  ctx.signal?.throwIfAborted()
  stats.total = (stats.total ?? 0) + plan.reduce((n, f) => n + f.uids.length, 0)
  ctx.onProgress?.(stats)

  for (const folder of plan) {
    for (let i = 0; i < folder.uids.length; i += BATCH) {
      ctx.signal?.throwIfAborted()
      await source.fetchRaw(folder.path, folder.uids.slice(i, i + BATCH), async (meta, raw) => {
        const labelIds = labelIdsFromImap(meta, folder.kind, labelsByName)
        const added = await ingestMessage(ctx.db, ctx.blobs, ctx.accountId, {
          gmailId: apiIdFromImap(meta.emailId),
          threadId: meta.threadId ? apiIdFromImap(meta.threadId) : null,
          labelIds,
          internalDate: meta.internalDate,
          snippet: '',
          sizeEstimate: meta.size,
          raw,
        }, (ctx.now ?? Date.now)())
        if (added) stats.added++
        stats.processed++
        ctx.onProgress?.(stats)
      })
    }
  }
  return stats
}

function toMeta(msg: { uid: number, emailId?: string, threadId?: string, labels?: Set<string>, flags?: Set<string>, internalDate?: Date | string, size?: number }): ImapMessageMeta {
  if (!msg.emailId) throw new Error('The IMAP server did not return Gmail message ids (X-GM-MSGID); only Gmail is supported')
  return {
    uid: msg.uid,
    emailId: msg.emailId,
    threadId: msg.threadId ?? null,
    gmailLabels: [...(msg.labels ?? [])],
    flags: [...(msg.flags ?? [])],
    internalDate: msg.internalDate ? new Date(msg.internalDate).getTime() : Date.now(),
    size: msg.size ?? 0,
  }
}

/** Read-only Gmail IMAP connection using an app password. */
export class GmailImapSource implements ImapSource {
  private client: ImapFlow

  constructor(email: string, appPassword: string) {
    this.client = new ImapFlow({
      host: 'imap.gmail.com',
      port: 993,
      secure: true,
      auth: { user: email, pass: appPassword },
      logger: false,
    })
  }

  /** Logs in; throws a readable error for a wrong app password or disabled IMAP. */
  async connect() {
    try {
      await this.client.connect()
    }
    catch (err) {
      const known = translate(err)
      if (known !== err) throw known
      const e = err as { responseText?: string, message?: string }
      throw new Error(`Could not connect to Gmail IMAP: ${e.responseText ?? e.message}`, { cause: err })
    }
  }

  /** Runs an IMAP operation, translating Gmail's limit and login errors */
  private async guard<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn()
    }
    catch (err) {
      throw translate(err)
    }
  }

  async folders() {
    const list = await this.guard(() => this.client.list())
    const all = list.find(f => f.specialUse === '\\All')
    if (!all) throw new Error('Gmail\'s "All Mail" folder is not visible over IMAP; enable "Show in IMAP" for it in Gmail\'s settings (Labels)')
    const trash = list.find(f => f.specialUse === '\\Trash')
    return [
      { path: all.path, kind: 'all' as const },
      ...(trash ? [{ path: trash.path, kind: 'trash' as const }] : []),
    ]
  }

  list(path: string) {
    return this.guard(async () => {
      // EXAMINE: read-only, never changes flags or anything else
      const mailbox = await this.client.mailboxOpen(path, { readOnly: true })
      if (!mailbox.exists) return []
      const out: ImapMessageMeta[] = []
      for await (const msg of this.client.fetch('1:*', { uid: true, flags: true, labels: true, threadId: true, internalDate: true, size: true })) {
        out.push(toMeta(msg))
      }
      return out
    })
  }

  async fetchRaw(path: string, uids: number[], onMessage: (meta: ImapMessageMeta, raw: Buffer) => Promise<void>) {
    if (!uids.length) return
    // Collect first: no other IMAP commands may run while a fetch is being iterated
    const batch = await this.guard(async () => {
      if (!this.client.mailbox || this.client.mailbox.path !== path) await this.client.mailboxOpen(path, { readOnly: true })
      const out: { meta: ImapMessageMeta, raw: Buffer }[] = []
      for await (const msg of this.client.fetch(uids.join(','), { uid: true, flags: true, labels: true, threadId: true, internalDate: true, size: true, source: true }, { uid: true })) {
        if (msg.source) out.push({ meta: toMeta(msg), raw: msg.source })
      }
      return out
    })
    for (const { meta, raw } of batch) await onMessage(meta, raw)
  }

  async close() {
    try {
      await this.client.logout()
    }
    catch {
      this.client.close()
    }
  }
}
