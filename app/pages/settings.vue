<script setup lang="ts">
import { useIntervalFn } from '@vueuse/core'

useHead({ title: 'Accounts & sync' })

const toast = useToast()
const route = useRoute()
const router = useRouter()
const { refresh: refreshFolders } = useFolders()
const { data: accounts, refresh, status } = useFetch('/api/accounts', { default: () => [] })
const { data: stats, refresh: refreshStats } = useFetch('/api/stats')

// Poll while a sync is running so progress and counts update
const anyRunning = computed(() => accounts.value.some(a => a.running))
const { pause, resume } = useIntervalFn(async () => {
  const wasRunning = anyRunning.value
  await refresh()
  if (wasRunning && !anyRunning.value) await Promise.all([refreshFolders(), refreshStats()])
}, 2000, { immediate: false })
watch(anyRunning, running => (running ? resume() : pause()), { immediate: true })

async function onChanged() {
  await refresh()
  await Promise.all([refreshFolders(), refreshStats()])
}

// Result of the OAuth redirect flow
onMounted(() => {
  const { added, error } = route.query
  if (typeof added === 'string') offerFirstSync(added)
  if (typeof error === 'string') toast.add({ title: 'Adding the account failed', description: error, color: 'error' })
  if (added || error) router.replace({ query: {} })
})

// --- first download of a newly added account: fast import (IMAP) or regular sync (API) ---
const firstSync = ref<{ id: number, email: string } | null>(null)
const firstSyncOpen = ref(false)
const importFor = ref<{ id: number, email: string } | null>(null)
const importOpen = ref(false)

async function offerFirstSync(email: string) {
  await refresh()
  await refreshFolders()
  const account = accounts.value.find(a => a.email === email.toLowerCase())
  if (!account) return
  if (account.initialSyncDone) {
    toast.add({ title: 'Access renewed', description: account.email, color: 'success' })
    return
  }
  firstSync.value = { id: account.id, email: account.email }
  firstSyncOpen.value = true
}

function chooseFastImport() {
  importFor.value = firstSync.value
  firstSyncOpen.value = false
  importOpen.value = true
}

async function chooseRegularSync() {
  firstSyncOpen.value = false
  if (!firstSync.value) return
  await $fetch(`/api/accounts/${firstSync.value.id}/sync`, { method: 'POST', body: { mode: 'auto' } })
    .catch(err => toast.add({ title: 'Could not start sync', description: errorMessage(err), color: 'error' }))
  await refresh()
}

// --- add account ---
const adding = ref(false)
const paste = ref<{ url: string, redirectUri: string } | null>(null)
const pasteOpen = ref(false)

async function addAccount() {
  adding.value = true
  try {
    const res = await $fetch('/api/auth/google/start')
    if (res.pasteMode) {
      paste.value = { url: res.url, redirectUri: res.redirectUri }
      pasteOpen.value = true
    }
    else {
      window.location.href = res.url
    }
  }
  catch (err) {
    toast.add({ title: 'Cannot start Google sign-in', description: errorMessage(err), color: 'error' })
  }
  finally {
    adding.value = false
  }
}

async function onPasted(email: string) {
  await offerFirstSync(email)
}
</script>

<template>
  <div class="flex flex-1 min-w-0">
    <UDashboardPanel id="settings">
      <template #header>
        <UDashboardNavbar title="Accounts & sync">
          <template #leading>
            <UDashboardSidebarCollapse />
          </template>
          <template #right>
            <UButton
              icon="i-lucide-plus"
              label="Add Gmail account"
              :loading="adding"
              @click="addAccount"
            />
          </template>
        </UDashboardNavbar>
      </template>

      <template #body>
        <div class="max-w-4xl w-full mx-auto space-y-6">
          <UAlert
            v-if="status === 'success' && !accounts.length"
            icon="i-lucide-info"
            color="info"
            variant="subtle"
            title="No accounts yet"
            description="Add a Gmail account to start archiving. Mailstore only asks for read-only access: it can never change or delete anything in Gmail."
          />

          <AccountCard
            v-for="account in accounts"
            :key="account.id"
            :account="account"
            @changed="onChanged"
          />

          <UCard v-if="stats">
            <template #header>
              <span class="font-semibold">Storage</span>
            </template>
            <div class="grid grid-cols-2 sm:grid-cols-4 gap-4 text-sm">
              <div>
                <p class="text-xs text-muted">
                  Messages
                </p>
                <p class="text-lg font-semibold tabular-nums">
                  {{ formatCount(stats.messages?.total ?? 0) }}
                </p>
              </div>
              <div>
                <p class="text-xs text-muted">
                  Original size
                </p>
                <p class="text-lg font-semibold tabular-nums">
                  {{ formatBytes(stats.messages?.raw ?? 0) }}
                </p>
              </div>
              <div>
                <p class="text-xs text-muted">
                  On disk (compressed)
                </p>
                <p class="text-lg font-semibold tabular-nums">
                  {{ formatBytes(stats.storage.blobs) }}
                </p>
              </div>
              <div>
                <p class="text-xs text-muted">
                  Database
                </p>
                <p class="text-lg font-semibold tabular-nums">
                  {{ formatBytes(stats.storage.database) }}
                </p>
              </div>
            </div>
            <template #footer>
              <div class="flex flex-wrap gap-2">
                <UButton
                  icon="i-lucide-file-down"
                  label="Export everything (mbox)"
                  color="neutral"
                  variant="outline"
                  to="/api/export"
                  external
                  download
                />
                <UButton
                  icon="i-lucide-file-down"
                  label="Export trash (mbox)"
                  color="neutral"
                  variant="ghost"
                  to="/api/export?folder=trash"
                  external
                  download
                />
              </div>
            </template>
          </UCard>

          <UCard>
            <template #header>
              <span class="font-semibold">How deletes are handled</span>
            </template>
            <ul class="text-sm space-y-2 text-muted list-disc ps-5">
              <li>Mail you move to Gmail's trash moves to <strong class="text-default">Trash › In Gmail trash</strong> here.</li>
              <li>When Gmail deletes it for good (after 30 days, or when you empty the trash), it moves to <strong class="text-default">Trash › Gone from Gmail</strong>. The archived copy is kept.</li>
              <li>Mail taken out of Gmail's trash returns to your archive.</li>
              <li>Restoring a message here keeps it in the archive, whatever Gmail does afterwards.</li>
              <li>Only "Delete forever" or "Empty" here removes mail from the archive. Mailstore never changes your Gmail.</li>
            </ul>
          </UCard>
        </div>
      </template>
    </UDashboardPanel>

    <AddAccountModal
      v-if="paste"
      v-model:open="pasteOpen"
      :url="paste.url"
      :redirect-uri="paste.redirectUri"
      @added="onPasted"
    />

    <UModal
      v-model:open="firstSyncOpen"
      title="Account added"
      :description="firstSync?.email"
    >
      <template #body>
        <div class="space-y-3 text-sm">
          <p>How should the first download run?</p>
          <button
            type="button"
            class="w-full text-left rounded-md border border-default p-3 hover:bg-elevated/60 cursor-pointer"
            @click="chooseFastImport"
          >
            <span class="font-medium flex items-center gap-2">
              <UIcon
                name="i-lucide-zap"
                class="text-primary"
              />
              Fast import (recommended)
            </span>
            <span class="block text-muted mt-1">
              Over IMAP with an app password: thousands of messages in minutes.
            </span>
          </button>
          <button
            type="button"
            class="w-full text-left rounded-md border border-default p-3 hover:bg-elevated/60 cursor-pointer"
            @click="chooseRegularSync"
          >
            <span class="font-medium flex items-center gap-2">
              <UIcon name="i-lucide-refresh-cw" />
              Regular sync
            </span>
            <span class="block text-muted mt-1">
              Through the read-only Gmail API, no app password needed. About 100 messages per minute.
            </span>
          </button>
          <p class="text-xs text-muted">
            If you choose neither, the background sync starts a regular sync within 15 minutes.
          </p>
        </div>
      </template>
    </UModal>

    <ImapImportModal
      v-if="importFor"
      v-model:open="importOpen"
      :account-id="importFor.id"
      :email="importFor.email"
      :has-app-password="false"
      @started="onChanged"
      @changed="onChanged"
    />
  </div>
</template>
