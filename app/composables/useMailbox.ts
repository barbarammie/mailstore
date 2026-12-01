import type { LocationQueryRaw } from 'vue-router'

export type Folder = 'all' | 'label' | 'trash'

export interface MailboxView {
  account?: number
  folder: Folder
  label?: string
  trash?: 'trash' | 'gone' | 'removed'
  q?: string
}

/** The mailbox view lives in the URL query, so views can be bookmarked and survive reloads. */
export function useMailbox() {
  const route = useRoute()

  const view = computed<MailboxView>(() => {
    const q = route.query
    const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined)
    const account = Number(str(q.account))
    const folder = str(q.folder)
    return {
      account: Number.isInteger(account) && account > 0 ? account : undefined,
      folder: folder === 'label' || folder === 'trash' ? folder : 'all',
      label: str(q.label),
      trash: q.trash === 'trash' || q.trash === 'gone' || q.trash === 'removed' ? q.trash : undefined,
      q: str(q.q),
    }
  })

  const selected = computed(() => {
    const id = Number(route.query.m)
    return Number.isInteger(id) && id > 0 ? id : null
  })

  function viewQuery(v: MailboxView): LocationQueryRaw {
    const out: LocationQueryRaw = {}
    if (v.account) out.account = String(v.account)
    if (v.folder !== 'all') out.folder = v.folder
    if (v.label) out.label = v.label
    if (v.trash) out.trash = v.trash
    if (v.q) out.q = v.q
    return out
  }

  function isView(v: MailboxView) {
    const cur = view.value
    return cur.account === v.account && cur.folder === v.folder && cur.label === v.label && cur.trash === v.trash
  }

  function select(id: number | null) {
    return navigateTo({ path: '/', query: { ...route.query, m: id ? String(id) : undefined } }, { replace: true })
  }

  function search(q: string) {
    return navigateTo({ path: '/', query: viewQuery({ ...view.value, q: q.trim() || undefined }) })
  }

  return { view, selected, viewQuery, isView, select, search }
}

export function useFolders() {
  return useFetch('/api/folders', { key: 'folders', default: () => [] })
}
