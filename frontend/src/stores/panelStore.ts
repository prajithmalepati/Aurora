import { create } from "zustand"

export type Panel = "queue" | "lyrics"

/** Which side panel is out: one at a time. */
export const usePanelStore = create<{ open: Panel | null; toggle: (panel: Panel) => void; close: () => void }>((set) => ({
  open: null,
  toggle: (panel) => set((s) => ({ open: s.open === panel ? null : panel })),
  close: () => set({ open: null }),
}))
