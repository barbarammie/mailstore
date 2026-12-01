<script setup lang="ts">
const props = defineProps<{ id: number }>()
const emit = defineEmits<{ close: [], changed: [] }>()

const toast = useToast()
const { data: folders } = useFolders()
const { data: message, status, error } = useFetch(() => `/api/messages/${props.id}`, { key: `message-${props.id}` })

const labelNames = computed(() => {
  const m = message.value
  if (!m) return []
  const account = folders.value?.find(a => a.accountId === m.accountId)
  const all = account ? [...account.system, ...account.categories, ...account.user] : []
  return m.labels
    .map(id => all.find(l => l.id === id))
    .filter((l): l is NonNullable<typeof l> => !!l)
})

const addressList = (list: { name: string, address: string }[]) =>
  list.map(a => (a.name ? `${a.name} <${a.address}>` : a.address)).join(', ')

const busy = ref(false)
const confirmPurge = ref(false)

async function restore() {
  busy.value = true
  try {
    await $fetch(`/api/messages/${props.id}/restore`, { method: 'POST' })
    toast.add({ title: 'Restored', description: 'The message is back in your archive. Gmail was not changed.', color: 'success' })
    emit('changed')
  }
  catch (err) {
    toast.add({ title: 'Restore failed', description: errorMessage(err), color: 'error' })
  }
  finally {
    busy.value = false
  }
}

async function moveToTrash() {
  busy.value = true
  try {
    await $fetch(`/api/messages/${props.id}/trash`, { method: 'POST' })
    toast.add({
      title: 'Moved to Trash',
      description: 'Under Trash › Removed by you. Gmail was not changed.',
      actions: [{ label: 'Undo', color: 'neutral', variant: 'outline', onClick: () => { restore() } }],
    })
    emit('changed')
  }
  catch (err) {
    toast.add({ title: 'Could not move to Trash', description: errorMessage(err), color: 'error' })
  }
  finally {
    busy.value = false
  }
}

async function purge() {
  busy.value = true
  try {
    await $fetch(`/api/messages/${props.id}`, { method: 'DELETE' })
    confirmPurge.value = false
    toast.add({ title: 'Deleted permanently', color: 'success' })
    emit('changed')
    emit('close')
  }
  catch (err) {
    toast.add({ title: 'Delete failed', description: errorMessage(err), color: 'error' })
  }
  finally {
    busy.value = false
  }
}

defineShortcuts({ escape: () => emit('close') })
</script>

<template>
  <UDashboardPanel
    id="reader"
    :ui="{ body: 'gap-4' }"
  >
    <template #header>
      <UDashboardNavbar :toggle="false">
        <template #leading>
          <UButton
            icon="i-lucide-x"
            color="neutral"
            variant="ghost"
            aria-label="Close"
            @click="emit('close')"
          />
        </template>
        <template #right>
          <template v-if="message?.state === 'trashed'">
            <UButton
              icon="i-lucide-archive-restore"
              label="Restore"
              color="neutral"
              variant="outline"
              :loading="busy"
              @click="restore"
            />
            <UButton
              icon="i-lucide-trash-2"
              label="Delete forever"
              color="error"
              variant="soft"
              :disabled="busy"
              @click="confirmPurge = true"
            />
          </template>
          <UTooltip
            v-else-if="message"
            text="Move to Trash (local only, Gmail is not changed)"
          >
            <UButton
              icon="i-lucide-trash-2"
              color="neutral"
              variant="ghost"
              :loading="busy"
              aria-label="Move to Trash"
              @click="moveToTrash"
            />
          </UTooltip>
          <UTooltip text="Download original (.eml)">
            <UButton
              icon="i-lucide-download"
              color="neutral"
              variant="ghost"
              :to="`/api/messages/${id}/raw`"
              external
              download
              aria-label="Download original"
            />
          </UTooltip>
        </template>
      </UDashboardNavbar>
    </template>

    <template #body>
      <div
        v-if="status === 'pending' && !message"
        class="flex justify-center py-12"
      >
        <UIcon
          name="i-lucide-loader-circle"
          class="size-6 animate-spin text-muted"
        />
      </div>
      <UAlert
        v-else-if="error"
        color="error"
        variant="subtle"
        :title="errorMessage(error)"
      />
      <template v-else-if="message">
        <UAlert
          v-if="message.removedAt"
          color="neutral"
          variant="subtle"
          icon="i-lucide-user-x"
          title="Removed by you"
          :description="`Moved to the Trash on ${fullDate(message.removedAt)}. Restore it, or delete it forever. Gmail was not changed.`"
        />
        <UAlert
          v-else-if="message.state === 'trashed'"
          :color="message.gmailStatus === 'gone' ? 'error' : 'warning'"
          variant="subtle"
          :icon="message.gmailStatus === 'gone' ? 'i-lucide-archive-x' : 'i-lucide-trash'"
          :title="message.gmailStatus === 'gone' ? 'Deleted from Gmail' : 'In Gmail trash'"
          :description="message.gmailStatus === 'gone'
            ? `Gmail no longer has this message (gone since ${fullDate(message.goneAt)}). This archive keeps it until you delete it here.`
            : `Moved to Gmail's trash on ${fullDate(message.trashedAt)}. Gmail deletes it for good after 30 days; this archive keeps it.`"
        />
        <UAlert
          v-else-if="message.restoredAt && message.gmailStatus !== 'present'"
          color="neutral"
          variant="subtle"
          icon="i-lucide-archive-restore"
          :title="`Restored locally on ${fullDate(message.restoredAt)}`"
          :description="message.gmailStatus === 'gone' ? 'Gmail no longer has this message.' : 'It is still in Gmail\'s trash.'"
        />

        <div>
          <h1 class="text-xl font-semibold text-highlighted break-words">
            {{ message.subject || '(no subject)' }}
          </h1>
          <div
            v-if="labelNames.length"
            class="flex flex-wrap gap-1 mt-2"
          >
            <UBadge
              v-for="l in labelNames"
              :key="l.id"
              color="neutral"
              variant="subtle"
              size="sm"
            >
              <span
                v-if="l.color"
                class="size-2 rounded-full"
                :style="{ background: l.color }"
              />
              {{ l.name }}
            </UBadge>
          </div>
        </div>

        <dl class="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
          <dt class="text-muted">
            From
          </dt>
          <dd class="break-all">
            <span class="font-medium">{{ message.fromName }}</span>
            <span class="text-muted"> &lt;{{ message.fromAddress }}&gt;</span>
          </dd>
          <template v-if="message.to.length">
            <dt class="text-muted">
              To
            </dt>
            <dd class="break-all">
              {{ addressList(message.to) }}
            </dd>
          </template>
          <template v-if="message.cc.length">
            <dt class="text-muted">
              Cc
            </dt>
            <dd class="break-all">
              {{ addressList(message.cc) }}
            </dd>
          </template>
          <template v-if="message.body?.bcc">
            <dt class="text-muted">
              Bcc
            </dt>
            <dd class="break-all">
              {{ message.body.bcc }}
            </dd>
          </template>
          <dt class="text-muted">
            Date
          </dt>
          <dd>{{ fullDate(message.date) }}</dd>
        </dl>

        <div
          v-if="message.attachments.some(a => !a.inline)"
          class="flex flex-wrap gap-2"
        >
          <UButton
            v-for="a in message.attachments.filter(a => !a.inline)"
            :key="a.id"
            :to="`/api/messages/${id}/attachments/${a.partIndex}`"
            external
            download
            icon="i-lucide-paperclip"
            color="neutral"
            variant="outline"
            size="sm"
          >
            <span class="truncate max-w-60">{{ a.filename }}</span>
            <span class="text-muted text-xs">{{ formatBytes(a.size) }}</span>
          </UButton>
        </div>

        <UAlert
          v-if="message.bodyError"
          color="error"
          variant="subtle"
          :title="message.bodyError"
        />
        <MailFrame
          v-else-if="message.body"
          :html="message.body.html"
        />
      </template>
    </template>
  </UDashboardPanel>

  <UModal
    v-model:open="confirmPurge"
    title="Delete forever?"
    description="The message and its stored original are removed from this archive. This cannot be undone. Gmail is not changed."
  >
    <template #footer>
      <div class="flex justify-end gap-2 w-full">
        <UButton
          label="Cancel"
          color="neutral"
          variant="ghost"
          @click="confirmPurge = false"
        />
        <UButton
          label="Delete forever"
          color="error"
          :loading="busy"
          @click="purge"
        />
      </div>
    </template>
  </UModal>
</template>
