<script setup lang="ts">
/**
 * Fast first import over IMAP with a Gmail app password. The password goes to the server for
 * this one import and is never stored.
 */
const open = defineModel<boolean>('open', { default: false })
const props = defineProps<{ accountId: number, email: string }>()
const emit = defineEmits<{ started: [] }>()

const password = ref('')
const submitting = ref(false)
const error = ref<string | null>(null)

watch(open, (value) => {
  if (value) {
    password.value = ''
    error.value = null
  }
})

async function submit() {
  submitting.value = true
  error.value = null
  try {
    await $fetch(`/api/accounts/${props.accountId}/import`, { method: 'POST', body: { appPassword: password.value } })
    password.value = ''
    open.value = false
    emit('started')
  }
  catch (err) {
    error.value = errorMessage(err)
  }
  finally {
    submitting.value = false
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
          <li>When the import is done, delete the app password again.</li>
        </ol>
        <UAlert
          icon="i-lucide-shield-check"
          color="neutral"
          variant="subtle"
          title="Read-only, never stored"
          description="Folders are opened read-only and messages are not marked as read. The app password is only used for this import and is not saved."
        />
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
          :disabled="!password"
          :loading="submitting"
          @click="submit"
        />
      </div>
    </template>
  </UModal>
</template>
