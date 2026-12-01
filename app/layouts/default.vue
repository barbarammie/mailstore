<script setup lang="ts">
import type { NavigationMenuItem } from '@nuxt/ui'
import type { MailboxView } from '~/composables/useMailbox'

const { data: folders } = useFolders()
const { viewQuery, isView } = useMailbox()
const route = useRoute()

const onMail = computed(() => route.path === '/')

function link(label: string, icon: string, v: MailboxView, count?: number, extra: Partial<NavigationMenuItem> = {}): NavigationMenuItem {
  return {
    label,
    icon,
    to: { path: '/', query: viewQuery(v) },
    active: onMail.value && isView(v),
    badge: count ? formatCount(count) : undefined,
    ...extra,
  }
}

const SYSTEM_ICONS: Record<string, string> = {
  INBOX: 'i-lucide-inbox',
  STARRED: 'i-lucide-star',
  IMPORTANT: 'i-lucide-bookmark',
  SENT: 'i-lucide-send',
}

/** Trash with its two sub-views, for one account or (account undefined) all accounts */
function trashItem(account: number | undefined, t: { inGmailTrash: number, gone: number, removed: number }): NavigationMenuItem {
  const total = t.inGmailTrash + t.gone + t.removed
  return {
    ...link('Trash', 'i-lucide-trash-2', { account, folder: 'trash' }, total),
    defaultOpen: total > 0,
    children: [
      link('In Gmail trash', 'i-lucide-trash', { account, folder: 'trash', trash: 'trash' }, t.inGmailTrash),
      link('Gone from Gmail', 'i-lucide-archive-x', { account, folder: 'trash', trash: 'gone' }, t.gone),
      link('Removed by you', 'i-lucide-user-x', { account, folder: 'trash', trash: 'removed' }, t.removed),
    ],
  }
}

// Combined views across accounts; only useful (and shown) with two or more accounts
const combinedItems = computed<NavigationMenuItem[]>(() => {
  const list = folders.value ?? []
  if (list.length < 2) return []
  const sum = (f: (a: typeof list[number]) => number) => list.reduce((n, a) => n + f(a), 0)
  return [
    link('All mail', 'i-lucide-mails', { folder: 'all' }, sum(a => a.total)),
    trashItem(undefined, { inGmailTrash: sum(a => a.trash.inGmailTrash), gone: sum(a => a.trash.gone), removed: sum(a => a.trash.removed) }),
  ]
})

const accountItems = computed(() => (folders.value ?? []).map((a) => {
  const items: NavigationMenuItem[] = [
    link('All mail', 'i-lucide-mails', { account: a.accountId, folder: 'all' }, a.total),
    ...a.system.map(l => link(l.name, SYSTEM_ICONS[l.id] ?? 'i-lucide-folder', { account: a.accountId, folder: 'label', label: l.id }, l.count)),
  ]
  if (a.categories.length) {
    items.push({
      label: 'Categories',
      icon: 'i-lucide-layers',
      children: a.categories.map(l => link(l.name, 'i-lucide-tag', { account: a.accountId, folder: 'label', label: l.id }, l.count)),
    })
  }
  for (const l of a.user) {
    items.push(link(l.name, 'i-lucide-tag', { account: a.accountId, folder: 'label', label: l.id }, l.count, l.color ? { ui: { linkLeadingIcon: 'text-(--label-color)' }, style: { '--label-color': l.color } } : {}))
  }
  items.push(trashItem(a.accountId, a.trash))
  return { email: a.email, accountId: a.accountId, items }
}))

const footerItems = computed<NavigationMenuItem[]>(() => [
  { label: 'Accounts & sync', icon: 'i-lucide-settings', to: '/settings' },
])
</script>

<template>
  <UDashboardGroup unit="rem">
    <UDashboardSidebar
      id="sidebar"
      collapsible
      resizable
      :default-size="17"
      :min-size="13"
      :max-size="26"
      :ui="{ footer: 'border-t border-default' }"
    >
      <template #header="{ collapsed }">
        <NuxtLink
          to="/"
          class="flex items-center gap-2 px-1"
        >
          <img
            src="/logo.png"
            alt=""
            class="size-6 shrink-0"
          >
          <span
            v-if="!collapsed"
            class="font-semibold"
          >Mailstore</span>
        </NuxtLink>
      </template>

      <template #default="{ collapsed }">
        <template v-if="combinedItems.length">
          <USeparator
            v-if="!collapsed"
            label="All accounts"
            :ui="{ label: 'text-xs text-muted' }"
          />
          <UNavigationMenu
            :collapsed="collapsed"
            :items="combinedItems"
            orientation="vertical"
          />
        </template>

        <template
          v-for="(account, index) in accountItems"
          :key="account.accountId"
        >
          <USeparator
            v-if="!collapsed"
            :label="account.email"
            :ui="{ label: 'truncate text-xs text-muted' }"
            :class="{ 'mt-2': index > 0 || combinedItems.length }"
          />
          <USeparator
            v-else
            class="mt-2"
          />
          <UNavigationMenu
            :collapsed="collapsed"
            :items="account.items"
            orientation="vertical"
          />
        </template>
      </template>

      <template #footer="{ collapsed }">
        <UNavigationMenu
          :collapsed="collapsed"
          :items="footerItems"
          orientation="vertical"
          class="w-full"
        />
      </template>
    </UDashboardSidebar>

    <slot />
  </UDashboardGroup>
</template>
