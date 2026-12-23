import { create } from "zustand"
import { useStage } from "@/night/stage"

export type Panel = "queue" | "lyrics"

interface PanelState {
  open: Panel | null
  /** it was opened on the song page */
  onSongPage: boolean
  /** it took the other panel's place: the panel stays, and only what it holds changes */
  swapped: boolean
  toggle: (panel: Panel) => void
  close: () => void
}

/** Which side panel is out: one at a time. */
export const usePanelStore = create<PanelState>((set) => ({
  open: null,
  onSongPage: false,
  swapped: false,
  toggle: (panel) =>
    set((s) => {
      const lifted = useStage.getState().lifted
      return {
        open: s.open === panel ? null : panel,
        onSongPage: lifted,
        // on the song page the words are not a panel: the queue slides there
        swapped: !lifted && s.open !== null && s.open !== panel,
      }
    }),
  close: () => set({ open: null, swapped: false }),
}))

// the words asked for on the song page belong to it
useStage.subscribe((s, was) => {
  const { open, onSongPage, close } = usePanelStore.getState()
  if (was.lifted && !s.lifted && open === "lyrics" && onSongPage) close()
})
