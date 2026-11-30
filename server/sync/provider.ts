/**
 * What the sync engine needs from a mailbox. Gmail is the only implementation for now;
 * tests use an in-memory fake (tests/fixtures/fake-provider.ts).
 */
export interface MailProvider {
  getProfile(): Promise<{ email: string, historyId: string }>
  listLabels(): Promise<RemoteLabel[]>
  /** All message ids (spam and trash included), optionally restricted to messages carrying a label */
  listIds(opts?: { labelId?: string, signal?: AbortSignal }): Promise<string[]>
  /** Full raw message, or null when it no longer exists */
  getMessage(id: string): Promise<RemoteMessage | null>
  /** Current label ids only, or null when the message no longer exists */
  getLabelIds(id: string): Promise<string[] | null>
  /** Changes since a history id, oldest first. Throws HistoryExpiredError when Gmail no longer has it. */
  history(startHistoryId: string): Promise<{ events: HistoryEvent[], historyId: string }>
}

export interface RemoteLabel {
  id: string
  name: string
  type: 'system' | 'user'
  color: string | null
}

export interface RemoteMessage {
  id: string
  threadId: string | null
  labelIds: string[]
  internalDate: number
  snippet: string
  sizeEstimate: number
  raw: Buffer
}

export type HistoryEvent
  = | { type: 'added', id: string, labelIds: string[] }
    | { type: 'deleted', id: string }
    | { type: 'labelsAdded' | 'labelsRemoved', id: string, labelIds: string[] }

export class HistoryExpiredError extends Error {
  constructor() {
    super('Gmail history id expired; a reconcile is needed')
  }
}

/** Labels that are never archived: drafts change id on every save, spam is noise. */
export const SKIPPED_LABELS = ['SPAM', 'DRAFT'] as const

export function isSkipped(labelIds: readonly string[]): boolean {
  return SKIPPED_LABELS.some(l => labelIds.includes(l))
}
