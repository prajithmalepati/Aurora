import { create } from "zustand"
import { useStage } from "@/night/stage"

export type Panel = "queue" | "lyrics"

interface PanelState {
  open: Panel | null
  /** it was opened on the song page */
  onSongPage: boolean
  toggle: (panel: Panel) => void
  close: () => void
}

/** Which side panel is out: one at a time. */
export const usePanelStore = create<PanelState>((set) => ({
  open: null,
  onSongPage: false,
  toggle: (panel) => set((s) => ({ open: s.open === panel ? null : panel, onSongPage: useStage.getState().lifted })),
  close: () => set({ open: null }),
}))

// the words asked for on the song page belong to it
useStage.subscribe((s, was) => {
  const { open, onSongPage, close } = usePanelStore.getState()
  if (was.lifted && !s.lifted && open === "lyrics" && onSongPage) close()
})
