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
// Ticked messages for bulk actions; cleared whenever the folder or search changes
const selection = useSelection(items, total)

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

watch(() => JSON.stringify(viewQuery(view.value)), () => {
  selection.clear()
  load(true)
}, { immediate: true })

async function onChanged() {
  await Promise.all([load(true), refreshFolders()])
}

// --- bulk actions on ticked messages (local archive only, never Gmail) ---
const inTrash = computed(() => view.value.folder === 'trash')
const bulkBusy = ref(false)
const confirmBulk = ref<null | 'trash' | 'purge'>(null)

/** What the server should act on: the ticked ids, or everything matching the current view */
function selectionBody() {
  return selection.allMatching.value
    ? { query: viewQuery(view.value) }
    : { ids: [...selection.checked.value] }
}

async function runBulk(action: 'trash' | 'restore' | 'purge') {
  bulkBusy.value = true
  const body = selectionBody()
  try {
    const { changed } = await $fetch('/api/messages/bulk', { method: 'POST', body: { action, ...body } })
    confirmBulk.value = null
    const ids = 'ids' in body ? body.ids : null
    if (action === 'trash') {
      toast.add({
        title: `${formatCount(changed)} moved to Trash`,
        description: 'Under Trash › Removed by you. Gmail was not changed.',
        actions: ids ? [{ label: 'Undo', color: 'neutral', variant: 'outline', onClick: () => undoTrash(ids) }] : undefined,
      })
    }
    else if (action === 'restore') toast.add({ title: `${formatCount(changed)} restored`, color: 'success' })
    else toast.add({ title: `${formatCount(changed)} deleted forever`, color: 'success' })
    if (selection.includes(selected.value)) await select(null)
    selection.clear()
    await onChanged()
  }
  catch (err) {
    toast.add({ title: 'The action failed', description: errorMessage(err), color: 'error' })
  }
  finally {
    bulkBusy.value = false
  }
}

async function undoTrash(ids: number[]) {
  await $fetch('/api/messages/bulk', { method: 'POST', body: { action: 'restore', ids } })
    .catch(err => toast.add({ title: 'Undo failed', description: errorMessage(err), color: 'error' }))
  await onChanged()
}

/** Large or irreversible actions ask first */
function requestBulk(action: 'trash' | 'restore' | 'purge') {
  if (action === 'purge' || (action === 'trash' && selection.allMatching.value)) confirmBulk.value = action
  else runBulk(action)
}

async function exportSelection() {
  if (selection.allMatching.value) {
    window.location.href = exportUrl.value
    return
  }
  bulkBusy.value = true
  try {
    const blob = await $fetch<Blob>('/api/export', { method: 'POST', body: { ids: [...selection.checked.value] }, responseType: 'blob' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `mailstore-selection-${new Date().toISOString().slice(0, 10)}.mbox`
    a.click()
    URL.revokeObjectURL(url)
  }
  catch (err) {
    toast.add({ title: 'Export failed', description: errorMessage(err), color: 'error' })
  }
  finally {
    bulkBusy.value = false
  }
}

defineShortcuts({
  escape: () => {
    if (selection.count.value) selection.clear()
  },
  delete: () => {
    if (selection.count.value) requestBulk(inTrash.value ? 'purge' : 'trash')
  },
})

// --- title and search ---
const title = computed(() => {
  const v = view.value
  const account = folders.value?.find(a => a.accountId === v.account)
  const prefix = account && (folders.value?.length ?? 0) > 1 ? `${account.email} · ` : ''
  if (v.folder === 'trash') {
    const names = { trash: 'In Gmail trash', gone: 'Gone from Gmail', removed: 'Removed by you' }
    return prefix + (v.trash ? names[v.trash] : 'Trash')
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

        <div class="ps-3 pe-4 py-1.5 border-b border-default flex items-center gap-2 text-xs text-muted min-h-10">
          <UCheckbox
            :model-value="selection.headerState.value"
            :disabled="!items.length"
            aria-label="Select all loaded messages"
            @update:model-value="selection.toggleAllLoaded()"
          />
          <template v-if="selection.count.value">
            <span class="text-default font-medium tabular-nums">{{ formatCount(selection.count.value) }} selected</span>
            <UButton
              v-if="selection.canSelectAllMatching.value"
              :label="`Select all ${formatCount(total ?? 0)}`"
              color="primary"
              variant="link"
              size="xs"
              class="px-0"
              @click="selection.selectAllMatching()"
            />
            <span class="flex-1" />
            <template v-if="inTrash">
              <UTooltip text="Restore to the archive">
                <UButton
                  icon="i-lucide-archive-restore"
                  color="neutral"
                  variant="ghost"
                  size="sm"
                  :disabled="bulkBusy"
                  aria-label="Restore"
                  @click="requestBulk('restore')"
                />
              </UTooltip>
              <UTooltip text="Delete forever">
                <UButton
                  icon="i-lucide-trash-2"
                  color="error"
                  variant="ghost"
                  size="sm"
                  :disabled="bulkBusy"
                  aria-label="Delete forever"
                  @click="requestBulk('purge')"
                />
              </UTooltip>
            </template>
            <UTooltip
              v-else
              text="Move to Trash (local only)"
            >
              <UButton
                icon="i-lucide-trash-2"
                color="neutral"
                variant="ghost"
                size="sm"
                :disabled="bulkBusy"
                aria-label="Move to Trash"
                @click="requestBulk('trash')"
              />
            </UTooltip>
            <UTooltip text="Export selection as mbox">
              <UButton
                icon="i-lucide-file-down"
                color="neutral"
                variant="ghost"
                size="sm"
                :loading="bulkBusy"
                aria-label="Export selection"
                @click="exportSelection"
              />
            </UTooltip>
            <UTooltip text="Clear selection (Esc)">
              <UButton
                icon="i-lucide-x"
                color="neutral"
                variant="ghost"
                size="sm"
                aria-label="Clear selection"
                @click="selection.clear()"
              />
            </UTooltip>
          </template>
          <template v-else-if="inTrash">
            <span class="flex-1">Trashed in Gmail, gone from Gmail, or removed by you. Kept until you delete it here.</span>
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
          </template>
          <span
            v-else
            class="flex-1"
          >Tick messages to move them to the Trash or export them</span>
        </div>
      </template>

      <template #body>
        <MessageList
          :items="items"
          :selected-id="selected"
          :checked="selection.checked.value"
          :all-checked="selection.allMatching.value"
          :loading="loading"
          :has-more="!!nextCursor"
          @select="select"
          @check="selection.toggle"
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
      :open="!!confirmBulk"
      :title="confirmBulk === 'purge'
        ? `Delete ${formatCount(selection.count.value)} messages forever?`
        : `Move ${formatCount(selection.count.value)} messages to the Trash?`"
      :description="confirmBulk === 'purge'
        ? 'They are removed from the archive permanently, including their stored originals. This cannot be undone. Gmail is not changed.'
        : 'They move to Trash › Removed by you, from where you can restore them. Gmail is not changed.'"
      @update:open="(open) => { if (!open) confirmBulk = null }"
    >
      <template #footer>
        <div class="flex justify-end gap-2 w-full">
          <UButton
            label="Cancel"
            color="neutral"
            variant="ghost"
            @click="confirmBulk = null"
          />
          <UButton
            :label="confirmBulk === 'purge' ? 'Delete forever' : 'Move to Trash'"
            :color="confirmBulk === 'purge' ? 'error' : 'primary'"
            :loading="bulkBusy"
            @click="runBulk(confirmBulk!)"
          />
        </div>
      </template>
    </UModal>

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
