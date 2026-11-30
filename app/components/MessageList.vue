<script setup lang="ts">
import { useIntersectionObserver } from '@vueuse/core'

export interface ListItem {
  id: number
  subject: string
  fromName: string
  fromAddress: string
  date: number
  snippet: string
  hasAttachments: boolean
  state: 'active' | 'trashed'
  gmailStatus: 'present' | 'trash' | 'gone'
}

const props = defineProps<{
  items: ListItem[]
  selectedId: number | null
  loading: boolean
  hasMore: boolean
}>()

const emit = defineEmits<{
  select: [id: number]
  more: []
}>()

const sentinel = useTemplateRef<HTMLElement>('sentinel')
useIntersectionObserver(sentinel, ([entry]) => {
  if (entry?.isIntersecting && props.hasMore && !props.loading) emit('more')
}, { rootMargin: '400px' })

const rows = useTemplateRef<HTMLElement[]>('rows')
watch(() => props.selectedId, (id) => {
  const index = props.items.findIndex(i => i.id === id)
  rows.value?.[index]?.scrollIntoView({ block: 'nearest' })
})

function move(delta: number) {
  if (!props.items.length) return
  const index = props.items.findIndex(i => i.id === props.selectedId)
  const next = props.items[Math.min(props.items.length - 1, Math.max(0, index + delta))]
  if (next) emit('select', next.id)
}

defineShortcuts({
  arrowdown: () => move(1),
  arrowup: () => move(-1),
  j: () => move(1),
  k: () => move(-1),
})
</script>

<template>
  <div class="divide-y divide-default">
    <button
      v-for="item in items"
      ref="rows"
      :key="item.id"
      type="button"
      class="block w-full text-left px-4 py-3 border-l-2 transition-colors cursor-pointer"
      :class="item.id === selectedId
        ? 'border-primary bg-primary/10'
        : 'border-transparent hover:bg-elevated/60'"
      @click="emit('select', item.id)"
    >
      <div class="flex items-center gap-2 text-sm">
        <span class="font-medium truncate flex-1 text-highlighted">{{ senderLabel(item.fromName, item.fromAddress) }}</span>
        <UIcon
          v-if="item.hasAttachments"
          name="i-lucide-paperclip"
          class="size-3.5 text-muted shrink-0"
        />
        <span class="text-xs text-muted shrink-0 tabular-nums">{{ listDate(item.date) }}</span>
      </div>
      <div class="flex items-center gap-2 mt-0.5">
        <span class="text-sm truncate flex-1">{{ item.subject || '(no subject)' }}</span>
        <UBadge
          v-if="item.state === 'trashed'"
          :color="item.gmailStatus === 'gone' ? 'error' : 'warning'"
          variant="subtle"
          size="sm"
          class="shrink-0"
        >
          {{ item.gmailStatus === 'gone' ? 'Gone from Gmail' : 'Gmail trash' }}
        </UBadge>
      </div>
      <p class="text-xs text-muted line-clamp-1 mt-0.5">
        {{ item.snippet }}
      </p>
    </button>

    <div
      ref="sentinel"
      class="p-4 flex justify-center"
    >
      <UIcon
        v-if="loading"
        name="i-lucide-loader-circle"
        class="size-5 animate-spin text-muted"
      />
      <span
        v-else-if="!items.length"
        class="text-sm text-muted py-8"
      >No messages</span>
    </div>
  </div>
</template>
