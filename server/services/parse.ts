import { simpleParser, type AddressObject, type Attachment, type ParsedMail } from 'mailparser'

export interface Address {
  name: string
  address: string
}

export interface ParsedSummary {
  subject: string
  from: Address
  to: Address[]
  cc: Address[]
  date: number | null
  messageId: string | null
  /** Plain text used for the full-text index */
  text: string
  attachments: AttachmentMeta[]
}

export interface AttachmentMeta {
  partIndex: number
  filename: string
  contentType: string
  size: number
  contentId: string | null
  inline: boolean
}

function flatten(value: AddressObject | AddressObject[] | undefined): Address[] {
  if (!value) return []
  const list = Array.isArray(value) ? value : [value]
  const out: Address[] = []
  for (const obj of list) {
    for (const entry of obj.value) {
      if (entry.group) {
        for (const member of entry.group) out.push({ name: member.name ?? '', address: (member.address ?? '').toLowerCase() })
      }
      else {
        out.push({ name: entry.name ?? '', address: (entry.address ?? '').toLowerCase() })
      }
    }
  }
  return out
}

function attachmentMeta(a: Attachment, partIndex: number): AttachmentMeta {
  return {
    partIndex,
    filename: a.filename || `attachment-${partIndex + 1}`,
    contentType: a.contentType || 'application/octet-stream',
    size: a.size ?? a.content?.length ?? 0,
    contentId: a.cid ?? null,
    inline: a.contentDisposition === 'inline' && !!a.cid,
  }
}

export function parseRaw(raw: Buffer): Promise<ParsedMail> {
  return simpleParser(raw, { skipImageLinks: true, keepCidLinks: true })
}

export async function summarize(raw: Buffer): Promise<ParsedSummary> {
  const mail = await parseRaw(raw)
  const from = flatten(mail.from)[0] ?? { name: '', address: '' }
  const date = mail.date && !Number.isNaN(mail.date.getTime()) ? mail.date.getTime() : null
  return {
    subject: mail.subject ?? '',
    from,
    to: flatten(mail.to),
    cc: flatten(mail.cc),
    date,
    messageId: mail.messageId ?? null,
    text: (mail.text ?? '').slice(0, 200_000),
    attachments: mail.attachments.map(attachmentMeta),
  }
}
