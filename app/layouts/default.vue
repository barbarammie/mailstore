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

const totals = computed(() => {
  const list = folders.value ?? []
  return {
    all: list.reduce((n, a) => n + a.total, 0),
    inGmailTrash: list.reduce((n, a) => n + a.trash.inGmailTrash, 0),
    gone: list.reduce((n, a) => n + a.trash.gone, 0),
  }
})

const topItems = computed<NavigationMenuItem[]>(() => [
  link('All mail', 'i-lucide-mails', { folder: 'all' }, totals.value.all),
  {
    label: 'Trash',
    icon: 'i-lucide-trash-2',
    to: { path: '/', query: viewQuery({ folder: 'trash' }) },
    active: onMail.value && isView({ folder: 'trash' }),
    badge: totals.value.inGmailTrash + totals.value.gone ? formatCount(totals.value.inGmailTrash + totals.value.gone) : undefined,
    defaultOpen: true,
    children: [
      { label: 'In Gmail trash', icon: 'i-lucide-trash', to: { path: '/', query: viewQuery({ folder: 'trash', trash: 'trash' }) }, active: onMail.value && isView({ folder: 'trash', trash: 'trash' }), badge: totals.value.inGmailTrash ? formatCount(totals.value.inGmailTrash) : undefined },
      { label: 'Gone from Gmail', icon: 'i-lucide-archive-x', to: { path: '/', query: viewQuery({ folder: 'trash', trash: 'gone' }) }, active: onMail.value && isView({ folder: 'trash', trash: 'gone' }), badge: totals.value.gone ? formatCount(totals.value.gone) : undefined },
    ],
  },
])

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
  items.push(link('Trash', 'i-lucide-trash-2', { account: a.accountId, folder: 'trash' }, a.trash.inGmailTrash + a.trash.gone))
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
          <UIcon
            name="i-lucide-archive"
            class="size-5 shrink-0 text-primary"
          />
          <span
            v-if="!collapsed"
            class="font-semibold"
          >Mailstore</span>
        </NuxtLink>
      </template>

      <template #default="{ collapsed }">
        <UNavigationMenu
          :collapsed="collapsed"
          :items="topItems"
          orientation="vertical"
        />

        <template
          v-for="account in accountItems"
          :key="account.accountId"
        >
          <USeparator
            v-if="!collapsed"
            :label="account.email"
            :ui="{ label: 'truncate text-xs text-muted' }"
            class="mt-2"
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
