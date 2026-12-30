/* The Mix view's state. It lives outside the view, so that the picks are still there on coming back. */
import { create } from "zustand"
import { stage } from "@/night/appStage"
import { nameCovers } from "@/night/covers"
import { loadIndex, type LibraryIndex } from "./index"
import { emptyState, prune, rowOf, type MixState } from "./model"
import { libraryVersion } from "./stale"

interface MixStore {
  index: LibraryIndex | null
  /** the library version the index was read at */
  version: number
  loading: boolean
  failed: boolean
  state: MixState
  scroll: number
  /** a new smart playlist is being chosen, begun from the side bar */
  making: boolean
  /** read the index if there is none or the library has changed */
  load(): Promise<void>
  change(next: (state: MixState) => MixState): void
}

/** While changes keep coming, as during an import, the index is read again only after a rest of so many times what the
 *  last reading took. The first change after a while is shown at once. */
const REST = 8
let rested = 0
let waiting = 0

export const useMix = create<MixStore>()((set, get) => ({
  index: null,
  version: -1,
  loading: false,
  failed: false,
  state: emptyState(),
  scroll: 0,
  making: false,

  load: async () => {
    const version = libraryVersion()
    if (get().loading || get().version === version) return
    const began = performance.now()
    if (get().index && began < rested) {
      waiting ||= window.setTimeout(() => {
        waiting = 0
        void get().load()
      }, rested - began)
      return
    }
    set({ loading: true, failed: false })
    try {
      const index = await loadIndex()
      nameCovers((id) => {
        const row = rowOf(index, id)
        return row < 0 ? undefined : index.coverKey[index.coverOf[row]]
      })
      set({ index, version, loading: false, state: prune(get().state, index) })
      stage.renamed()
      const now = performance.now()
      rested = now + (now - began) * REST
      // something changed while it was on its way
      if (libraryVersion() !== version) void get().load()
    } catch (error) {
      console.error("Library index failed:", error)
      set({ loading: false, failed: true })
    }
  },

  change: (next) => set({ state: next(get().state) }),
}))
