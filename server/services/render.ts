import { parseRaw } from './parse'

export interface RenderedMessage {
  /** HTML body (or plain text converted to HTML); shown in a sandboxed iframe without scripts */
  html: string
  text: string
  bcc: string
  replyTo: string
  headers: { key: string, value: string }[]
}

const SHOWN_HEADERS = ['from', 'to', 'cc', 'bcc', 'reply-to', 'date', 'subject', 'message-id', 'list-id', 'list-unsubscribe']

function headerText(value: unknown): string {
  if (value == null) return ''
  if (typeof value === 'string') return value
  if (value instanceof Date) return value.toISOString()
  if (Array.isArray(value)) return value.map(headerText).join(', ')
  if (typeof value === 'object' && 'text' in (value as object)) return String((value as { text: string }).text)
  if (typeof value === 'object' && 'value' in (value as object)) return String((value as { value: string }).value)
  return String(value)
}

/** Parses a raw message for display. Inline images (cid:) point to the attachment endpoint. */
export async function renderMessage(raw: Buffer, messageId: number): Promise<RenderedMessage> {
  const mail = await parseRaw(raw)
  const cidToPart = new Map<string, number>()
  mail.attachments.forEach((a, i) => {
    if (a.cid) cidToPart.set(a.cid.replace(/^<|>$/g, '').toLowerCase(), i)
  })

  let html = typeof mail.html === 'string' ? mail.html : (mail.textAsHtml ?? '')
  html = html
    .replace(/cid:([^"'\s)>]+)/gi, (match, cid: string) => {
      const part = cidToPart.get(decodeURIComponent(cid).toLowerCase())
      return part === undefined ? match : `/api/messages/${messageId}/attachments/${part}?inline=1`
    })
    // A refresh would navigate the frame away from the message
    .replace(/<meta[^>]+http-equiv\s*=\s*["']?refresh[^>]*>/gi, '')

  return {
    html,
    text: mail.text ?? '',
    bcc: headerText(mail.bcc),
    replyTo: headerText(mail.replyTo),
    headers: [...mail.headers].filter(([key]) => SHOWN_HEADERS.includes(key)).map(([key, value]) => ({ key, value: headerText(value) })),
  }
}
