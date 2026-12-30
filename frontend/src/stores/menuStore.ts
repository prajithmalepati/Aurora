import { create } from "zustand"
import type { SmartPlaylistDefinition, Song } from "@/types"
import type { Target } from "@/lib/menuTarget"

export interface OpenMenu {
  target: Target
  x: number
  y: number
  /** opened from the keyboard: the first entry is chosen */
  keyboard: boolean
  /** where the focus was, and goes back to */
  back: HTMLElement | null
  /** what it was opened on, marked while it is open */
  mark: Element | null
  /** one for every opening */
  n: number
}

export type MenuDialog =
  | { kind: "delete-songs"; songs: Song[]; done?: () => void }
  | { kind: "delete-playlist"; id: number; name: string; online?: boolean }
  | { kind: "delete-smart"; sp: SmartPlaylistDefinition }
  | { kind: "delete-tag"; id: number; name: string; count: number }
  | { kind: "edit-song"; songs: Song[] }
  | { kind: "rename-smart" }

/** A place the menu sends a view to, which the view takes once it is there. */
type Visit = { album: string; by?: string | null } | { folder: string } | { editPlaylist: number }

interface MenuState {
  menu: OpenMenu | null
  dialog: MenuDialog | null
  visit: Visit | null
  /** raised when the menu has changed songs: views that hold their own lists read them again */
  revision: number
}

export const useMenu = create<MenuState>(() => ({ menu: null, dialog: null, visit: null, revision: 0 }))

interface Point {
  x: number
  y: number
}

interface How {
  keyboard?: boolean
  mark?: Element | null
}

let count = 0

const focused = () =>
  typeof document === "undefined" ? null : (document.activeElement as HTMLElement | null)

/** Open the menu at a point, or under an element. */
export function openMenu(at: Point | Element, target: Target, { keyboard = false, mark }: How = {}): void {
  const old = useMenu.getState().menu
  old?.mark?.removeAttribute("data-menu-open")
  let point: Point
  if ("getBoundingClientRect" in at) {
    const box = at.getBoundingClientRect()
    point = { x: box.left + Math.min(box.width / 2, 24), y: box.bottom + 2 }
  } else point = at
  const marked = mark ?? ("getBoundingClientRect" in at ? at : null)
  marked?.setAttribute("data-menu-open", "")
  useMenu.setState({
    menu: {
      ...point,
      target,
      keyboard,
      // opened again from within a menu, it goes back to where the first one did
      back: old && focused()?.closest(".app-menu") ? old.back : focused(),
      mark: marked,
      n: ++count,
    },
  })
}

export function closeMenu(restore = true): void {
  const menu = useMenu.getState().menu
  if (!menu) return
  menu.mark?.removeAttribute("data-menu-open")
  useMenu.setState({ menu: null })
  if (restore) menu.back?.focus({ preventScroll: true })
}
