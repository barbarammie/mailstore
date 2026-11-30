<script setup lang="ts">
import { breakpointsTailwind, useBreakpoints } from '@vueuse/core'
import type { ListItem } from '~/components/MessageList.vue'

const { view, selected, select, search, viewQuery } = useMailbox()
const { data: folders, refresh: refreshFolders } = useFolders()
const toast = useToast()

const isMobile = useBreakpoints(breakpointsTailwind).smaller('lg')

// --- list with keyset pagination ---
const items = ref<ListItem[]>([])
const total = ref<number | null>(null)
const nextCursor = ref<string | null>(null)
const loading = ref(false)
let generation = 0

async function load(reset: boolean) {
  const gen = reset ? ++generation : generation
  loading.value = true
  try {
    const res = await $fetch('/api/messages', {
      query: { ...viewQuery(view.value), cursor: reset ? undefined : nextCursor.value ?? undefined, limit: 50 },
    })
    if (gen !== generation) return
    items.value = reset ? res.items : [...items.value, ...res.items]
    nextCursor.value = res.nextCursor
    if (reset) total.value = res.total
  }
  catch (err) {
    toast.add({ title: 'Could not load messages', description: errorMessage(err), color: 'error' })
  }
  finally {
    if (gen === generation) loading.value = false
  }
}

watch(() => JSON.stringify(viewQuery(view.value)), () => load(true), { immediate: true })

async function onChanged() {
  await Promise.all([load(true), refreshFolders()])
}

// --- title and search ---
const title = computed(() => {
  const v = view.value
  const account = folders.value?.find(a => a.accountId === v.account)
  const prefix = account && (folders.value?.length ?? 0) > 1 ? `${account.email} · ` : ''
  if (v.folder === 'trash') {
    return prefix + (v.trash === 'gone' ? 'Gone from Gmail' : v.trash === 'trash' ? 'In Gmail trash' : 'Trash')
  }
  if (v.folder === 'label' && v.label) {
    const all = account ? [...account.system, ...account.categories, ...account.user] : []
    return prefix + (all.find(l => l.id === v.label)?.name ?? v.label)
  }
  return `${prefix}All mail`
})
useHead({ title })

const searchInput = ref(view.value.q ?? '')
watch(() => view.value.q, (q) => {
  searchInput.value = q ?? ''
})

const searchRef = useTemplateRef<{ inputRef: HTMLInputElement }>('searchRef')
defineShortcuts({ '/': () => searchRef.value?.inputRef?.focus() })

const exportUrl = computed(() => {
  const params = new URLSearchParams(viewQuery(view.value) as Record<string, string>)
  return `/api/export?${params}`
})

// --- trash ---
const confirmEmpty = ref(false)
const emptying = ref(false)
async function emptyTrash() {
  emptying.value = true
  try {
    const { purged } = await $fetch('/api/trash/purge', {
      method: 'POST',
      body: { accountId: view.value.account, status: view.value.trash },
    })
    toast.add({ title: `${formatCount(purged)} messages deleted permanently`, color: 'success' })
    confirmEmpty.value = false
    await select(null)
    await onChanged()
  }
  catch (err) {
    toast.add({ title: 'Emptying the trash failed', description: errorMessage(err), color: 'error' })
  }
  finally {
    emptying.value = false
  }
}

const readerOpen = computed({
  get: () => !!selected.value,
  set: (open) => {
    if (!open) select(null)
  },
})
</script>

<template>
  <div class="flex flex-1 min-w-0">
    <UDashboardPanel
      id="list"
      :default-size="30"
      :min-size="22"
      :max-size="45"
      resizable
      :ui="{ body: 'p-0 sm:p-0 gap-0' }"
    >
      <template #header>
        <UDashboardNavbar :title="title">
          <template #leading>
            <UDashboardSidebarCollapse />
          </template>
          <template #right>
            <UBadge
              v-if="total !== null"
              color="neutral"
              variant="subtle"
            >
              {{ formatCount(total) }}
            </UBadge>
            <UTooltip text="Export these messages as mbox">
              <UButton
                icon="i-lucide-file-down"
                color="neutral"
                variant="ghost"
                :to="exportUrl"
                external
                download
                aria-label="Export as mbox"
              />
            </UTooltip>
          </template>
        </UDashboardNavbar>

        <div class="px-4 py-2 border-b border-default">
          <form @submit.prevent="search(searchInput)">
            <UInput
              ref="searchRef"
              v-model="searchInput"
              icon="i-lucide-search"
              placeholder="Search (from: to: subject: has:attachment before: after:)"
              class="w-full"
              :ui="{ trailing: 'pe-1' }"
            >
              <template
                v-if="searchInput"
                #trailing
              >
                <UButton
                  icon="i-lucide-x"
                  color="neutral"
                  variant="link"
                  size="sm"
                  aria-label="Clear search"
                  @click="searchInput = ''; search('')"
                />
              </template>
            </UInput>
          </form>
        </div>

        <div
          v-if="view.folder === 'trash'"
          class="px-4 py-2 border-b border-default flex items-center gap-2 text-xs text-muted"
        >
          <span class="flex-1">Mail trashed or deleted in Gmail. It stays here until you delete it.</span>
          <UButton
            v-if="!view.q"
            label="Empty"
            icon="i-lucide-trash-2"
            color="error"
            variant="soft"
            size="xs"
            :disabled="!items.length"
            @click="confirmEmpty = true"
          />
        </div>
      </template>

      <template #body>
        <MessageList
          :items="items"
          :selected-id="selected"
          :loading="loading"
          :has-more="!!nextCursor"
          @select="select"
          @more="load(false)"
        />
      </template>
    </UDashboardPanel>

    <template v-if="!isMobile">
      <MessageReader
        v-if="selected"
        :id="selected"
        :key="selected"
        @close="select(null)"
        @changed="onChanged"
      />
      <div
        v-else
        class="hidden lg:flex flex-1 items-center justify-center"
      >
        <div class="text-center text-muted space-y-2">
          <UIcon
            name="i-lucide-mail-open"
            class="size-12 opacity-40"
          />
          <p class="text-sm">
            Select a message to read it
          </p>
          <p
            v-if="!folders?.length"
            class="text-sm"
          >
            No accounts yet. <ULink
              to="/settings"
              class="text-primary"
            >Add a Gmail account</ULink>
          </p>
        </div>
      </div>
    </template>

    <USlideover
      v-else
      v-model:open="readerOpen"
      :ui="{ content: 'max-w-full' }"
    >
      <template #content>
        <MessageReader
          v-if="selected"
          :id="selected"
          :key="selected"
          @close="select(null)"
          @changed="onChanged"
        />
      </template>
    </USlideover>

    <UModal
      v-model:open="confirmEmpty"
      title="Empty this trash view?"
      :description="`All ${total ?? ''} messages shown here are removed from the archive permanently. Gmail is not changed.`"
    >
      <template #footer>
        <div class="flex justify-end gap-2 w-full">
          <UButton
            label="Cancel"
            color="neutral"
            variant="ghost"
            @click="confirmEmpty = false"
          />
          <UButton
            label="Delete permanently"
            color="error"
            :loading="emptying"
            @click="emptyTrash"
          />
        </div>
      </template>
    </UModal>
  </div>
</template>
