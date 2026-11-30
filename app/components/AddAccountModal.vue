<script setup lang="ts">
/**
 * Paste flow for plain-http LAN setups: Google redirects to http://localhost/..., which fails
 * to load in the browser; the user copies that URL from the address bar and pastes it here.
 */
const open = defineModel<boolean>('open', { default: false })
const props = defineProps<{ url: string, redirectUri: string }>()
const emit = defineEmits<{ added: [email: string] }>()

const pasted = ref('')
const submitting = ref(false)
const error = ref<string | null>(null)

watch(open, (value) => {
  if (value) {
    pasted.value = ''
    error.value = null
  }
})

async function submit() {
  submitting.value = true
  error.value = null
  try {
    const { email } = await $fetch('/api/auth/google/paste', { method: 'POST', body: { url: pasted.value } })
    open.value = false
    emit('added', email)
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
    title="Add a Gmail account"
  >
    <template #body>
      <ol class="space-y-4 text-sm list-decimal ps-5">
        <li class="space-y-2">
          <p>Sign in with Google and allow read-only access to Gmail.</p>
          <UButton
            :to="props.url"
            target="_blank"
            icon="i-lucide-external-link"
            label="Open Google sign-in"
          />
        </li>
        <li class="space-y-2">
          <p>
            Google then sends you to <code class="text-xs">{{ props.redirectUri }}</code>, which shows an error page.
            That is expected: copy the full address from the address bar and paste it here.
          </p>
          <UInput
            v-model="pasted"
            placeholder="http://localhost/api/auth/google/callback?state=…&code=…"
            class="w-full"
            @keydown.enter="submit"
          />
        </li>
      </ol>
      <UAlert
        v-if="error"
        color="error"
        variant="subtle"
        :title="error"
        class="mt-4"
      />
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
          label="Add account"
          :disabled="!pasted"
          :loading="submitting"
          @click="submit"
        />
      </div>
    </template>
  </UModal>
</template>
