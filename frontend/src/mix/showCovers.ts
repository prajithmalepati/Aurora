import { useFilterStore } from "@/stores/filterStore"
import { useSmartPlaylistStore } from "@/stores/smartPlaylistStore"

/** Leave the typed query, however it was opened. */
export function showCovers(): void {
  const filter = useFilterStore.getState()
  filter.setTyping(false)
  filter.setIsQuickTagView(false)
  // left behind, an edit would turn the next "Save mix" into an overwrite
  useSmartPlaylistStore.getState().cancelEditing()
}
