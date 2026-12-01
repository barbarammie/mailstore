import { sql } from 'drizzle-orm'
import { index, integer, primaryKey, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core'

// All timestamps are epoch milliseconds.
const now = sql`(cast(unixepoch('subsec') * 1000 as integer))`

export const accounts = sqliteTable('accounts', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  email: text('email').notNull().unique(),
  provider: text('provider', { enum: ['gmail'] }).notNull().default('gmail'),
  /** AES-256-GCM encrypted OAuth refresh token (see server/services/crypto.ts) */
  refreshTokenEnc: text('refresh_token_enc').notNull(),
  /**
   * Optional Gmail app password for IMAP downloads, AES-256-GCM encrypted like the token.
   * Only stored when the user ticks "Remember"; removed automatically when Gmail rejects it.
   */
  imapPasswordEnc: text('imap_password_enc'),
  /** Gmail historyId to resume incremental sync from; null until the first full sync completed */
  historyId: text('history_id'),
  syncEnabled: integer('sync_enabled', { mode: 'boolean' }).notNull().default(true),
  lastSyncAt: integer('last_sync_at'),
  lastReconcileAt: integer('last_reconcile_at'),
  lastError: text('last_error'),
  createdAt: integer('created_at').notNull().default(now),
})

export const labels = sqliteTable('labels', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  accountId: integer('account_id').notNull().references(() => accounts.id, { onDelete: 'cascade' }),
  gmailId: text('gmail_id').notNull(),
  name: text('name').notNull(),
  type: text('type', { enum: ['system', 'user'] }).notNull(),
  color: text('color'),
}, t => [uniqueIndex('labels_account_gmail').on(t.accountId, t.gmailId)])

export const GMAIL_STATUSES = ['present', 'trash', 'gone'] as const
export type GmailStatus = typeof GMAIL_STATUSES[number]

export const messages = sqliteTable('messages', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  accountId: integer('account_id').notNull().references(() => accounts.id, { onDelete: 'cascade' }),
  gmailId: text('gmail_id').notNull(),
  threadId: text('thread_id'),
  messageIdHeader: text('message_id_header'),
  subject: text('subject').notNull().default(''),
  fromName: text('from_name').notNull().default(''),
  fromAddress: text('from_address').notNull().default(''),
  /** JSON array of { name, address } */
  toJson: text('to_json').notNull().default('[]'),
  ccJson: text('cc_json').notNull().default('[]'),
  /** Date header, falls back to internalDate */
  date: integer('date').notNull(),
  /** Gmail's receive time; used for ordering */
  internalDate: integer('internal_date').notNull(),
  snippet: text('snippet').notNull().default(''),
  size: integer('size').notNull().default(0),
  hasAttachments: integer('has_attachments', { mode: 'boolean' }).notNull().default(false),
  /** sha256 of the raw RFC822 bytes; the blob lives in <dataDir>/blobs */
  blobHash: text('blob_hash').notNull(),

  /** What Gmail says: still there, in Gmail's Trash, or permanently gone */
  gmailStatus: text('gmail_status', { enum: GMAIL_STATUSES }).notNull().default('present'),
  /** Local view, derived from gmailStatus, restoredAt and removedAt (see server/services/trash.ts) */
  state: text('state', { enum: ['active', 'trashed'] }).notNull().default('active'),
  trashedAt: integer('trashed_at'),
  goneAt: integer('gone_at'),
  /** Set when restored locally; the message then stays active whatever Gmail does */
  restoredAt: integer('restored_at'),
  /** Set when moved to the Trash locally ("Removed by you"); stays trashed whatever Gmail does */
  removedAt: integer('removed_at'),

  firstSeenAt: integer('first_seen_at').notNull().default(now),
  updatedAt: integer('updated_at').notNull().default(now),
}, t => [
  uniqueIndex('messages_account_gmail').on(t.accountId, t.gmailId),
  index('messages_list').on(t.accountId, t.state, t.internalDate),
  index('messages_state_date').on(t.state, t.internalDate),
  index('messages_blob').on(t.blobHash),
])

/** Gmail label ids per message (joined to `labels` by account + gmail id) */
export const messageLabels = sqliteTable('message_labels', {
  messageId: integer('message_id').notNull().references(() => messages.id, { onDelete: 'cascade' }),
  labelId: text('label_id').notNull(),
}, t => [
  primaryKey({ columns: [t.messageId, t.labelId] }),
  index('message_labels_label').on(t.labelId),
])

export const attachments = sqliteTable('attachments', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  messageId: integer('message_id').notNull().references(() => messages.id, { onDelete: 'cascade' }),
  /** Position in mailparser's attachment list, used to extract it again from the blob */
  partIndex: integer('part_index').notNull(),
  filename: text('filename').notNull(),
  contentType: text('content_type').notNull(),
  size: integer('size').notNull(),
  contentId: text('content_id'),
  inline: integer('inline', { mode: 'boolean' }).notNull().default(false),
}, t => [index('attachments_message').on(t.messageId)])

export const syncRuns = sqliteTable('sync_runs', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  accountId: integer('account_id').notNull().references(() => accounts.id, { onDelete: 'cascade' }),
  kind: text('kind', { enum: ['initial', 'incremental', 'reconcile', 'full', 'import'] }).notNull(),
  status: text('status', { enum: ['running', 'ok', 'error', 'cancelled'] }).notNull().default('running'),
  startedAt: integer('started_at').notNull().default(now),
  finishedAt: integer('finished_at'),
  processed: integer('processed').notNull().default(0),
  total: integer('total'),
  added: integer('added').notNull().default(0),
  trashed: integer('trashed').notNull().default(0),
  gone: integer('gone').notNull().default(0),
  restored: integer('restored').notNull().default(0),
  error: text('error'),
}, t => [index('sync_runs_account').on(t.accountId, t.startedAt)])
