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
  removedAt: number | null
}

const props = defineProps<{
  items: ListItem[]
  /** The message open in the reader */
  selectedId: number | null
  /** Messages ticked for a bulk action */
  checked: Set<number>
  /** "All N matching" is selected: every row counts as ticked */
  allChecked: boolean
  loading: boolean
  hasMore: boolean
}>()

const emit = defineEmits<{
  select: [id: number]
  check: [id: number, range: boolean]
  more: []
}>()

const sentinel = useTemplateRef<HTMLElement>('sentinel')
useIntersectionObserver(sentinel, ([entry]) => {
  if (entry?.isIntersecting && props.hasMore && !props.loading) emit('more')
}, { rootMargin: '400px' })

// Keep the open message visible (e.g. when moving with the arrow keys). Look the row up by id:
// a v-for ref array does not follow the order of the items after the list was re-rendered
// (e.g. switching between folders that share messages), which scrolled to the wrong row.
const root = useTemplateRef<HTMLElement>('root')
watch(() => props.selectedId, (id) => {
  if (id === null) return
  root.value?.querySelector(`[data-message-id="${id}"]`)?.scrollIntoView({ block: 'nearest' })
})

function move(delta: number) {
  if (!props.items.length) return
  const index = props.items.findIndex(i => i.id === props.selectedId)
  const next = props.items[Math.min(props.items.length - 1, Math.max(0, index + delta))]
  if (next) emit('select', next.id)
}

const isChecked = (id: number) => props.allChecked || props.checked.has(id)

function badge(item: ListItem) {
  if (item.state !== 'trashed') return null
  if (item.removedAt) return { label: 'Removed', color: 'neutral' as const }
  return item.gmailStatus === 'gone'
    ? { label: 'Gone from Gmail', color: 'error' as const }
    : { label: 'Gmail trash', color: 'warning' as const }
}

defineShortcuts({
  arrowdown: () => move(1),
  arrowup: () => move(-1),
  j: () => move(1),
  k: () => move(-1),
  // Tick or untick the open message
  x: () => {
    if (props.selectedId) emit('check', props.selectedId, false)
  },
})
</script>

<template>
  <div
    ref="root"
    class="divide-y divide-default"
  >
    <div
      v-for="item in items"
      :key="item.id"
      :data-message-id="item.id"
      class="flex border-l-2 transition-colors"
      :class="item.id === selectedId
        ? 'border-primary bg-primary/10'
        : isChecked(item.id) ? 'border-transparent bg-elevated/70' : 'border-transparent hover:bg-elevated/60'"
    >
      <label
        class="flex items-start pt-3.5 ps-3 pe-1 cursor-pointer"
        @click.prevent="emit('check', item.id, $event.shiftKey)"
      >
        <UCheckbox
          :model-value="isChecked(item.id)"
          :aria-label="`Select ${item.subject || 'message'}`"
          tabindex="-1"
          class="pointer-events-none"
        />
      </label>
      <button
        type="button"
        class="block flex-1 min-w-0 text-left ps-2 pe-4 py-3 cursor-pointer"
        @click="$event.shiftKey ? emit('check', item.id, true) : emit('select', item.id)"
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
            v-if="badge(item)"
            :color="badge(item)!.color"
            variant="subtle"
            size="sm"
            class="shrink-0"
          >
            {{ badge(item)!.label }}
          </UBadge>
        </div>
        <p class="text-xs text-muted line-clamp-1 mt-0.5">
          {{ item.snippet }}
        </p>
      </button>
    </div>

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
