<script setup lang="ts">
export interface Account {
  id: number
  email: string
  syncEnabled: boolean
  lastSyncAt: number | null
  lastReconcileAt: number | null
  lastError: string | null
  initialSyncDone: boolean
  hasAppPassword: boolean
  running: boolean
  counts: { active: number, inGmailTrash: number, gone: number, size: number }
  lastRun: {
    kind: string
    status: string
    processed: number
    total: number | null
    added: number
    trashed: number
    gone: number
    restored: number
    startedAt: number
    finishedAt: number | null
  } | null
}

const props = defineProps<{ account: Account }>()
const emit = defineEmits<{ changed: [] }>()
const toast = useToast()

const KIND_LABELS: Record<string, string> = {
  initial: 'First sync',
  incremental: 'Sync',
  reconcile: 'Reconcile',
  full: 'Full sync',
  import: 'IMAP import',
}

const progress = computed(() => {
  const r = props.account.lastRun
  if (!props.account.running || !r?.total) return null
  return Math.min(100, Math.round((r.processed / r.total) * 100))
})

async function sync(mode: 'auto' | 'full', refreshLabels = false) {
  try {
    await $fetch(`/api/accounts/${props.account.id}/sync`, { method: 'POST', body: { mode, refreshLabels } })
    emit('changed')
  }
  catch (err) {
    toast.add({ title: 'Could not start sync', description: errorMessage(err), color: 'error' })
  }
}

const stopping = ref(false)
async function stop() {
  stopping.value = true
  try {
    await $fetch(`/api/accounts/${props.account.id}/stop`, { method: 'POST' })
    toast.add({ title: 'Stopping sync', description: 'It stops after the requests in progress.' })
    emit('changed')
  }
  catch (err) {
    toast.add({ title: 'Could not stop the sync', description: errorMessage(err), color: 'error' })
  }
  finally {
    stopping.value = false
  }
}

async function toggleAuto(value: boolean) {
  try {
    await $fetch(`/api/accounts/${props.account.id}`, { method: 'PATCH', body: { syncEnabled: value } })
    emit('changed')
  }
  catch (err) {
    toast.add({ title: 'Could not change setting', description: errorMessage(err), color: 'error' })
  }
}

// --- full sync dialog ---
const fullOpen = ref(false)
const importOpen = ref(false)
const refreshLabels = ref(false)
async function startFull() {
  fullOpen.value = false
  await sync('full', refreshLabels.value)
}

// --- remove ---
const removeOpen = ref(false)
const removing = ref(false)
async function remove() {
  removing.value = true
  try {
    await $fetch(`/api/accounts/${props.account.id}`, { method: 'DELETE' })
    removeOpen.value = false
    toast.add({ title: `${props.account.email} removed`, color: 'success' })
    emit('changed')
  }
  catch (err) {
    toast.add({ title: 'Could not remove account', description: errorMessage(err), color: 'error' })
  }
  finally {
    removing.value = false
  }
}

// --- run history ---
const historyOpen = ref(false)
const { data: runs, refresh: refreshRuns } = useFetch(() => `/api/accounts/${props.account.id}/runs`, {
  immediate: false,
  key: `runs-${props.account.id}`,
})
watch(historyOpen, (open) => {
  if (open) refreshRuns()
})
watch(() => props.account.lastRun?.finishedAt, () => {
  if (historyOpen.value) refreshRuns()
})

const runColumns = [
  { accessorKey: 'startedAt', header: 'Started' },
  { accessorKey: 'kind', header: 'Kind' },
  { accessorKey: 'status', header: 'Status' },
  { accessorKey: 'changes', header: 'Changes' },
]

function runChanges(r: { added: number, trashed: number, gone: number, restored: number }) {
  const parts = [
    r.added && `+${formatCount(r.added)} new`,
    r.trashed && `${formatCount(r.trashed)} trashed`,
    r.gone && `${formatCount(r.gone)} gone`,
    r.restored && `${formatCount(r.restored)} restored`,
  ].filter(Boolean)
  return parts.join(', ') || 'no changes'
}
</script>

<template>
  <UCard>
    <template #header>
      <div class="flex flex-wrap items-center gap-3">
        <UIcon
          name="i-lucide-mail"
          class="size-5 text-primary"
        />
        <span class="font-semibold flex-1 truncate">{{ account.email }}</span>
        <UBadge
          v-if="account.running"
          color="info"
          variant="subtle"
          icon="i-lucide-refresh-cw"
          :ui="{ leadingIcon: 'animate-spin' }"
        >
          {{ KIND_LABELS[account.lastRun?.kind ?? ''] ?? 'Syncing' }}
        </UBadge>
        <UBadge
          v-else-if="account.lastError"
          color="error"
          variant="subtle"
          icon="i-lucide-circle-alert"
        >
          Error
        </UBadge>
        <UBadge
          v-else-if="!account.initialSyncDone"
          color="warning"
          variant="subtle"
        >
          Not synced yet
        </UBadge>
        <UTooltip
          v-if="account.hasAppPassword"
          text="An app password is stored: downloads use IMAP"
        >
          <UBadge
            color="neutral"
            variant="subtle"
            icon="i-lucide-key-round"
          >
            IMAP
          </UBadge>
        </UTooltip>
        <USwitch
          :model-value="account.syncEnabled"
          label="Auto-sync"
          @update:model-value="toggleAuto"
        />
      </div>
    </template>

    <div class="space-y-4">
      <div
        v-if="account.running && account.lastRun"
        class="space-y-1"
      >
        <UProgress
          :model-value="progress"
          :max="100"
          size="sm"
        />
        <p class="text-xs text-muted tabular-nums">
          {{ formatCount(account.lastRun.processed) }}<template v-if="account.lastRun.total">
            / {{ formatCount(account.lastRun.total) }}
          </template>
          processed · {{ formatCount(account.lastRun.added) }} new
        </p>
      </div>

      <UAlert
        v-if="account.lastError && !account.running"
        color="error"
        variant="subtle"
        :title="account.lastError"
        :description="/invalid_grant|unauthorized|401/i.test(account.lastError)
          ? 'Access was revoked or expired. Add the account again to renew it; the archive is kept.'
          : undefined"
      />

      <div class="grid grid-cols-2 sm:grid-cols-4 gap-4">
        <div>
          <p class="text-xs text-muted">
            Archived
          </p>
          <p class="text-lg font-semibold tabular-nums">
            {{ formatCount(account.counts.active) }}
          </p>
        </div>
        <div>
          <p class="text-xs text-muted">
            In Gmail trash
          </p>
          <p class="text-lg font-semibold tabular-nums">
            {{ formatCount(account.counts.inGmailTrash) }}
          </p>
        </div>
        <div>
          <p class="text-xs text-muted">
            Gone from Gmail
          </p>
          <p class="text-lg font-semibold tabular-nums">
            {{ formatCount(account.counts.gone) }}
          </p>
        </div>
        <div>
          <p class="text-xs text-muted">
            Mail size
          </p>
          <p class="text-lg font-semibold tabular-nums">
            {{ formatBytes(account.counts.size) }}
          </p>
        </div>
      </div>

      <p class="text-xs text-muted">
        Last sync {{ relativeTime(account.lastSyncAt) }} · last full comparison {{ relativeTime(account.lastReconcileAt) }}
      </p>

      <div
        v-if="historyOpen"
        class="border-t border-default pt-3"
      >
        <UTable
          :data="runs ?? []"
          :columns="runColumns"
          class="text-xs"
        >
          <template #startedAt-cell="{ row }">
            {{ fullDate(row.original.startedAt) }}
          </template>
          <template #kind-cell="{ row }">
            {{ KIND_LABELS[row.original.kind] ?? row.original.kind }}
          </template>
          <template #status-cell="{ row }">
            <UBadge
              :color="row.original.status === 'ok' ? 'success' : row.original.status === 'error' ? 'error' : row.original.status === 'cancelled' ? 'neutral' : 'info'"
              variant="subtle"
              size="sm"
            >
              {{ row.original.status }}
            </UBadge>
            <p
              v-if="row.original.error"
              class="text-error mt-1 whitespace-normal"
            >
              {{ row.original.error }}
            </p>
          </template>
          <template #changes-cell="{ row }">
            {{ runChanges(row.original) }}
          </template>
        </UTable>
      </div>
    </div>

    <template #footer>
      <div class="flex flex-wrap gap-2">
        <UTooltip
          v-if="account.running"
          text="Stops after the requests in progress. Nothing is lost; the next sync continues from here."
        >
          <UButton
            icon="i-lucide-square"
            label="Stop"
            color="error"
            variant="soft"
            :loading="stopping"
            @click="stop"
          />
        </UTooltip>
        <UButton
          v-else
          icon="i-lucide-refresh-cw"
          label="Sync now"
          @click="sync('auto')"
        />
        <UButton
          icon="i-lucide-list-checks"
          label="Full sync"
          color="neutral"
          variant="outline"
          :disabled="account.running"
          @click="fullOpen = true"
        />
        <UTooltip
          :text="account.running
            ? 'Stops the running sync and downloads the rest quickly over IMAP'
            : 'Download the whole mailbox quickly over IMAP with an app password'"
        >
          <UButton
            icon="i-lucide-zap"
            label="Fast import"
            color="neutral"
            :variant="account.initialSyncDone ? 'ghost' : 'outline'"
            @click="importOpen = true"
          />
        </UTooltip>
        <UButton
          icon="i-lucide-file-down"
          label="Export mbox"
          color="neutral"
          variant="ghost"
          :to="`/api/export?account=${account.id}`"
          external
          download
        />
        <UButton
          :icon="historyOpen ? 'i-lucide-chevron-up' : 'i-lucide-history'"
          label="History"
          color="neutral"
          variant="ghost"
          @click="historyOpen = !historyOpen"
        />
        <div class="flex-1" />
        <UButton
          icon="i-lucide-unlink"
          label="Remove"
          color="error"
          variant="ghost"
          :disabled="account.running"
          @click="removeOpen = true"
        />
      </div>
    </template>
  </UCard>

  <ImapImportModal
    v-model:open="importOpen"
    :account-id="account.id"
    :email="account.email"
    :has-app-password="account.hasAppPassword"
    @started="emit('changed')"
    @changed="emit('changed')"
  />

  <UModal
    v-model:open="fullOpen"
    title="Full sync"
    :description="account.email"
  >
    <template #body>
      <div class="space-y-4 text-sm">
        <p>Compares every message in Gmail with this archive:</p>
        <ul class="list-disc ps-5 space-y-1 text-muted">
          <li>downloads messages that are missing here</li>
          <li>moves messages that are in Gmail's trash or gone from Gmail to the local Trash</li>
          <li>restores messages that were taken out of Gmail's trash</li>
        </ul>
        <p class="text-muted">
          Nothing is downloaded twice and nothing is deleted from this archive.
        </p>
        <UCheckbox
          v-model="refreshLabels"
          label="Also refresh the labels of every message"
          description="One request per message, so this takes a while for large mailboxes."
        />
      </div>
    </template>
    <template #footer>
      <div class="flex justify-end gap-2 w-full">
        <UButton
          label="Cancel"
          color="neutral"
          variant="ghost"
          @click="fullOpen = false"
        />
        <UButton
          label="Start full sync"
          icon="i-lucide-list-checks"
          @click="startFull"
        />
      </div>
    </template>
  </UModal>

  <UModal
    v-model:open="removeOpen"
    :title="`Remove ${account.email}?`"
    description="This deletes the account and its entire local archive from Mailstore. Your Gmail is not changed. Export it first if you want to keep a copy."
  >
    <template #footer>
      <div class="flex justify-end gap-2 w-full">
        <UButton
          label="Cancel"
          color="neutral"
          variant="ghost"
          @click="removeOpen = false"
        />
        <UButton
          label="Remove account and archive"
          color="error"
          :loading="removing"
          @click="remove"
        />
      </div>
    </template>
  </UModal>
</template>
