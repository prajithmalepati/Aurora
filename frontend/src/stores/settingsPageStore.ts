/* Where the Settings page stands: its group, what is searched for, which "More" is open. */
import { onAndroid } from "@/lib/android"
import { create } from "zustand"
import { useSongStore } from "@/stores/songStore"

export const GROUPS = [
  { id: "folders", name: "Music folders", line: "Where Aurora finds your songs. Your files are never changed." },
  { id: "playback", name: "Playback", line: "How one song follows another, and how loud." },
  { id: "look", name: "Look and motion", line: "The sky behind this page shows every change at once." },
  { id: "connections", name: "Connections", line: "Your music server, cloud storage and online extras. Each stays off until you set it up." },
  { id: "app", name: "App", line: onAndroid ? "Size and help." : "Updates, size, keys and help." },
] as const

export type GroupId = (typeof GROUPS)[number]["id"]

interface SettingsPageState {
  group: GroupId
  query: string
  more: Partial<Record<GroupId, boolean>>
  setGroup: (group: GroupId) => void
  setQuery: (query: string) => void
  toggleMore: (group: GroupId) => void
}

export const useSettingsPage = create<SettingsPageState>((set) => ({
  group: "folders",
  query: "",
  more: {},
  setGroup: (group) => set({ group, query: "" }),
  setQuery: (query) => set({ query }),
  toggleMore: (group) => set((s) => ({ more: { ...s.more, [group]: !s.more[group] } })),
}))

export function openSettings(group?: GroupId): void {
  if (group) useSettingsPage.getState().setGroup(group)
  useSongStore.getState().setView({ kind: "settings" })
}
