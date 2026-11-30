import { gmail, type gmail_v1 } from '@googleapis/gmail'
import { OAuth2Client } from 'google-auth-library'
import { HistoryExpiredError, type HistoryEvent, type MailProvider, type RemoteLabel, type RemoteMessage } from './provider'
import { isNotFound, withRetry } from './limit'

export const GMAIL_SCOPES = ['https://www.googleapis.com/auth/gmail.readonly']

export interface OAuthConfig {
  clientId: string
  clientSecret: string
  redirectUri: string
}

export function oauthClient(config: OAuthConfig) {
  if (!config.clientId || !config.clientSecret) {
    throw new Error('NUXT_GOOGLE_CLIENT_ID and NUXT_GOOGLE_CLIENT_SECRET must be set')
  }
  return new OAuth2Client({ clientId: config.clientId, clientSecret: config.clientSecret, redirectUri: config.redirectUri })
}

export class GmailProvider implements MailProvider {
  private api: gmail_v1.Gmail

  constructor(config: OAuthConfig, refreshToken: string) {
    const auth = oauthClient(config)
    auth.setCredentials({ refresh_token: refreshToken })
    this.api = gmail({ version: 'v1', auth })
  }

  async getProfile() {
    const { data } = await withRetry(() => this.api.users.getProfile({ userId: 'me' }))
    return { email: data.emailAddress!, historyId: data.historyId! }
  }

  async listLabels(): Promise<RemoteLabel[]> {
    const { data } = await withRetry(() => this.api.users.labels.list({ userId: 'me' }))
    return (data.labels ?? []).map(l => ({
      id: l.id!,
      name: l.name ?? l.id!,
      type: l.type === 'user' ? 'user' : 'system',
      color: l.color?.backgroundColor ?? null,
    }))
  }

  async listIds(opts: { labelId?: string } = {}): Promise<string[]> {
    const ids: string[] = []
    let pageToken: string | undefined
    do {
      const { data } = await withRetry(() => this.api.users.messages.list({
        userId: 'me',
        includeSpamTrash: true,
        maxResults: 500,
        labelIds: opts.labelId ? [opts.labelId] : undefined,
        pageToken,
        fields: 'messages/id,nextPageToken',
      }))
      for (const m of data.messages ?? []) ids.push(m.id!)
      pageToken = data.nextPageToken ?? undefined
    } while (pageToken)
    return ids
  }

  async getMessage(id: string): Promise<RemoteMessage | null> {
    try {
      const { data } = await withRetry(() => this.api.users.messages.get({ userId: 'me', id, format: 'raw' }))
      return {
        id: data.id!,
        threadId: data.threadId ?? null,
        labelIds: data.labelIds ?? [],
        internalDate: Number(data.internalDate ?? Date.now()),
        snippet: data.snippet ?? '',
        sizeEstimate: data.sizeEstimate ?? 0,
        raw: Buffer.from(data.raw ?? '', 'base64url'),
      }
    }
    catch (err) {
      if (isNotFound(err)) return null
      throw err
    }
  }

  async getLabelIds(id: string): Promise<string[] | null> {
    try {
      const { data } = await withRetry(() => this.api.users.messages.get({ userId: 'me', id, format: 'minimal', fields: 'labelIds' }))
      return data.labelIds ?? []
    }
    catch (err) {
      if (isNotFound(err)) return null
      throw err
    }
  }

  async history(startHistoryId: string) {
    const events: HistoryEvent[] = []
    let pageToken: string | undefined
    let historyId = startHistoryId
    do {
      let data: gmail_v1.Schema$ListHistoryResponse
      try {
        ({ data } = await withRetry(() => this.api.users.history.list({ userId: 'me', startHistoryId, pageToken, maxResults: 500 })))
      }
      catch (err) {
        if (isNotFound(err)) throw new HistoryExpiredError()
        throw err
      }
      for (const h of data.history ?? []) {
        for (const a of h.messagesAdded ?? []) events.push({ type: 'added', id: a.message!.id!, labelIds: a.message!.labelIds ?? [] })
        for (const d of h.messagesDeleted ?? []) events.push({ type: 'deleted', id: d.message!.id! })
        for (const l of h.labelsAdded ?? []) events.push({ type: 'labelsAdded', id: l.message!.id!, labelIds: l.labelIds ?? [] })
        for (const l of h.labelsRemoved ?? []) events.push({ type: 'labelsRemoved', id: l.message!.id!, labelIds: l.labelIds ?? [] })
      }
      historyId = data.historyId ?? historyId
      pageToken = data.nextPageToken ?? undefined
    } while (pageToken)
    return { events, historyId }
  }
}
