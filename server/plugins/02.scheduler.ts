import { syncAll } from '../sync/runner'

/**
 * Background sync every NUXT_SYNC_INTERVAL_MINUTES (0 disables). Accounts are synced one after
 * another; an account that is already syncing (e.g. a manual full sync) is skipped.
 */
export default defineNitroPlugin((nitroApp) => {
  const minutes = Number(useRuntimeConfig().syncIntervalMinutes)
  if (!minutes || minutes <= 0 || import.meta.prerender) return

  let busy = false
  const tick = async () => {
    if (busy) return
    busy = true
    try {
      await syncAll(useSyncDeps())
    }
    finally {
      busy = false
    }
  }

  const first = setTimeout(tick, 30_000)
  const timer = setInterval(tick, minutes * 60_000)
  nitroApp.hooks.hook('close', () => {
    clearTimeout(first)
    clearInterval(timer)
  })
  console.info(`[sync] background sync every ${minutes} min`)
})
