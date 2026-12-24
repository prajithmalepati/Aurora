import { emptyState } from "@/mix/model"
import { useMix } from "@/mix/store"
import { useFilterStore } from "@/stores/filterStore"
import { useSmartPlaylistStore } from "@/stores/smartPlaylistStore"

/** Leave the typed query, however it was opened. */
export function showCovers(): void {
  const filter = useFilterStore.getState()
  filter.setTyping(false)
  filter.setIsQuickTagView(false)
  // left behind, an edit would turn the next "Save mix" into an overwrite
  useSmartPlaylistStore.getState().cancelEditing()
  useMix.setState({ making: false })
}

/** Mix with nothing chosen yet, for a new smart playlist. */
export function chooseSmartPlaylist(): void {
  showCovers()
  useMix.getState().change((s) => ({ ...emptyState(), arrange: s.arrange }))
  useMix.setState({ making: true, scroll: 0 })
}
