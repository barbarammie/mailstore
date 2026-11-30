<script setup lang="ts">
/**
 * Renders mail HTML in a sandboxed iframe: scripts, forms and navigation are blocked by the
 * sandbox, and a CSP blocks remote content (tracking pixels) until the user allows it.
 * allow-same-origin (without allow-scripts) only lets this component size the frame.
 */
const props = defineProps<{ html: string }>()

const allowRemote = ref(false)
watch(() => props.html, () => {
  allowRemote.value = false
})

const hasRemote = computed(() => /(?:src|background)\s*=\s*["']?\s*(?:https?:)?\/\/|url\(\s*["']?\s*(?:https?:)?\/\//i.test(props.html))

const srcdoc = computed(() => {
  const remote = allowRemote.value ? ' https: http:' : ''
  const csp = `default-src 'none'; img-src 'self' data: cid:${remote}; style-src 'unsafe-inline'${remote}; font-src data:${remote}; media-src 'self'${remote}`
  return `<!doctype html><html><head><meta charset="utf-8">`
    + `<meta http-equiv="Content-Security-Policy" content="${csp}">`
    + `<base target="_blank">`
    + `<style>html{color-scheme:light}body{margin:0;padding:16px;font:14px/1.5 system-ui,sans-serif;color:#1f2937;background:#fff;overflow-wrap:anywhere}img{max-width:100%;height:auto}pre{white-space:pre-wrap}table{max-width:100%}</style>`
    + `</head><body>${props.html}</body></html>`
})

const frame = useTemplateRef<HTMLIFrameElement>('frame')
const height = ref(300)
let observer: ResizeObserver | undefined

function onLoad() {
  observer?.disconnect()
  const doc = frame.value?.contentDocument
  if (!doc?.documentElement) return
  const measure = () => {
    height.value = Math.max(120, doc.documentElement.scrollHeight)
  }
  measure()
  observer = new ResizeObserver(measure)
  observer.observe(doc.documentElement)
}

onBeforeUnmount(() => observer?.disconnect())
</script>

<template>
  <div class="space-y-2">
    <UAlert
      v-if="hasRemote && !allowRemote"
      icon="i-lucide-image-off"
      color="neutral"
      variant="subtle"
      title="Remote images are blocked"
      description="Loading them tells the sender that this mail was opened."
      :actions="[{ label: 'Load images', color: 'neutral', variant: 'outline', onClick: () => { allowRemote = true } }]"
    />
    <iframe
      ref="frame"
      :srcdoc="srcdoc"
      sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
      referrerpolicy="no-referrer"
      class="w-full rounded-md border border-default bg-white"
      :style="{ height: `${height}px` }"
      title="Message body"
      @load="onLoad"
    />
  </div>
</template>
