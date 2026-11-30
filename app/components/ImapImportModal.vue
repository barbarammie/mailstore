<script setup lang="ts">
/**
 * Fast import over IMAP with a Gmail app password: the stored one, or a new one that is used
 * once or remembered (encrypted on the server).
 */
const open = defineModel<boolean>('open', { default: false })
const props = defineProps<{ accountId: number, email: string, hasAppPassword: boolean }>()
const emit = defineEmits<{ started: [], changed: [] }>()
const toast = useToast()

const password = ref('')
const remember = ref(false)
const enterNew = ref(false)
const submitting = ref(false)
const error = ref<string | null>(null)

const useStored = computed(() => props.hasAppPassword && !enterNew.value)

watch(open, (value) => {
  if (value) {
    password.value = ''
    remember.value = false
    enterNew.value = false
    error.value = null
  }
})

async function submit() {
  submitting.value = true
  error.value = null
  try {
    await $fetch(`/api/accounts/${props.accountId}/import`, {
      method: 'POST',
      body: useStored.value ? {} : { appPassword: password.value, remember: remember.value },
    })
    password.value = ''
    open.value = false
    emit('started')
  }
  catch (err) {
    error.value = errorMessage(err)
    // A rejected stored password is removed by the server
    if (useStored.value) emit('changed')
  }
  finally {
    submitting.value = false
  }
}

async function forget() {
  try {
    await $fetch(`/api/accounts/${props.accountId}/app-password`, { method: 'DELETE' })
    toast.add({ title: 'App password forgotten', description: 'Also delete it in your Google account.', color: 'success' })
    emit('changed')
  }
  catch (err) {
    error.value = errorMessage(err)
  }
}
</script>

<template>
  <UModal
    v-model:open="open"
    title="Fast import via IMAP"
    :description="email"
  >
    <template #body>
      <div class="space-y-4 text-sm">
        <p>
          Downloads your mailbox over IMAP, which has no per-minute limit. Thousands of messages take
          minutes instead of hours. Afterwards the normal sync takes over.
        </p>

        <template v-if="useStored">
          <UAlert
            icon="i-lucide-key-round"
            color="neutral"
            variant="subtle"
            title="An app password is stored for this account"
            description="It is also used automatically for the first sync, the weekly comparison and Full sync."
            :actions="[
              { label: 'Forget it', color: 'error', variant: 'ghost', onClick: forget },
              { label: 'Use another', color: 'neutral', variant: 'ghost', onClick: () => { enterNew = true } },
            ]"
          />
        </template>

        <template v-else>
          <ol class="list-decimal ps-5 space-y-1 text-muted">
            <li>
              Turn on <strong class="text-default">2-Step Verification</strong> for this Google account, if it isn't on yet.
            </li>
            <li>
              Create an app password at
              <ULink
                to="https://myaccount.google.com/apppasswords"
                target="_blank"
                class="text-primary"
              >myaccount.google.com/apppasswords</ULink>
              (any name, e.g. "Mailstore") and paste it below.
            </li>
          </ol>
          <UFormField label="App password">
            <UInput
              v-model="password"
              type="password"
              autocomplete="off"
              placeholder="xxxx xxxx xxxx xxxx"
              class="w-full"
              @keydown.enter="password && submit()"
            />
          </UFormField>
          <UCheckbox
            v-model="remember"
            label="Remember this app password"
            :description="remember
              ? 'Stored encrypted. Used for this import, the first sync, the weekly comparison and Full sync. An app password gives full access to the mailbox; Mailstore only reads.'
              : 'Used for this import only and not saved. Delete it in Google afterwards.'"
          />
        </template>

        <UAlert
          icon="i-lucide-shield-check"
          color="neutral"
          variant="subtle"
          title="Read-only"
          description="Folders are opened read-only and messages are not marked as read. Nothing in Gmail changes."
        />
        <UAlert
          v-if="error"
          color="error"
          variant="subtle"
          :title="error"
        />
      </div>
    </template>
    <template #footer>
      <div class="flex justify-end gap-2 w-full">
        <UButton
          label="Cancel"
          color="neutral"
          variant="ghost"
          @click="open = false"
        />
        <UButton
          label="Start import"
          icon="i-lucide-zap"
          :disabled="!useStored && !password"
          :loading="submitting"
          @click="submit"
        />
      </div>
    </template>
  </UModal>
</template>
