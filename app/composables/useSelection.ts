import type { Ref } from 'vue'

/**
 * Ticked messages in the list, for bulk actions. Either explicit ids (click, shift-click for a
 * range) or "all N matching" the current folder/search, including messages not loaded yet.
 */
export function useSelection(items: Ref<{ id: number }[]>, total: Ref<number | null>) {
  const checked = ref(new Set<number>())
  const allMatching = ref(false)
  let anchor: number | null = null

  const count = computed(() => (allMatching.value ? total.value ?? 0 : checked.value.size))
  const loadedAllChecked = computed(() => items.value.length > 0 && items.value.every(i => allMatching.value || checked.value.has(i.id)))
  /** Header checkbox: true, false or 'indeterminate' */
  const headerState = computed<boolean | 'indeterminate'>(() => {
    if (!count.value) return false
    return loadedAllChecked.value ? true : 'indeterminate'
  })
  /** Offer "select all N matching" once everything loaded is ticked and there is more */
  const canSelectAllMatching = computed(() => !allMatching.value && loadedAllChecked.value && (total.value ?? 0) > items.value.length)

  function materialize() {
    // Leaving "all matching": continue with the loaded messages as explicit ids
    if (!allMatching.value) return
    allMatching.value = false
    checked.value = new Set(items.value.map(i => i.id))
  }

  function toggle(id: number, range = false) {
    materialize()
    const set = new Set(checked.value)
    const from = anchor === null ? -1 : items.value.findIndex(i => i.id === anchor)
    const to = items.value.findIndex(i => i.id === id)
    if (range && from >= 0 && to >= 0) {
      for (let i = Math.min(from, to); i <= Math.max(from, to); i++) set.add(items.value[i]!.id)
    }
    else if (set.has(id)) set.delete(id)
    else set.add(id)
    checked.value = set
    anchor = id
  }

  function toggleAllLoaded() {
    if (loadedAllChecked.value) clear()
    else checked.value = new Set([...checked.value, ...items.value.map(i => i.id)])
  }

  function selectAllMatching() {
    allMatching.value = true
  }

  function clear() {
    checked.value = new Set()
    allMatching.value = false
    anchor = null
  }

  function includes(id: number | null) {
    return id !== null && (allMatching.value || checked.value.has(id))
  }

  return { checked, allMatching, count, headerState, canSelectAllMatching, toggle, toggleAllLoaded, selectAllMatching, clear, includes }
}
