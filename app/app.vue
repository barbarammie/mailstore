<script setup lang="ts">
useHead({
  titleTemplate: title => (title ? `${title} · Mailstore` : 'Mailstore'),
  htmlAttrs: { lang: 'en' },
})
</script>

<template>
  <UApp>
    <NuxtLayout>
      <NuxtPage />
    </NuxtLayout>
  </UApp>
</template>
