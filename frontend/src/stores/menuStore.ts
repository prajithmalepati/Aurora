import { create } from "zustand"
import type { SmartPlaylistDefinition, Song } from "@/types"
import type { Target } from "@/lib/menuTarget"
import { toSceneCover } from "@/night/covers"
import { rgb } from "@/night/ink"
import { paletteFor } from "@/night/palette"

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
  | { kind: "lyrics"; song: Song }
  | { kind: "rename-smart" }

/** A place the menu sends a view to, which the view takes once it is there. */
type Visit = { album: string; by?: string | null } | { folder: string } | { editPlaylist: number }

/** What the head of the menu shows. */
interface Look {
  /** the songs whose covers stand for the target */
  songs: Song[]
  /** the colour the first cover throws on the menu, once it is read */
  light?: string
}

interface MenuState {
  menu: OpenMenu | null
  look: Look
  dialog: MenuDialog | null
  visit: Visit | null
  /** raised when the menu has changed songs: views that hold their own lists read them again */
  revision: number
}

export const useMenu = create<MenuState>(() => ({ menu: null, look: { songs: [] }, dialog: null, visit: null, revision: 0 }))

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

/** Finds the cover of what menu `n` is about, and its light. A long list is not read for it. */
async function dress(n: number, target: Exclude<Target, { kind: "setting" }>): Promise<void> {
  const alone = target.kind === "album" || (target.kind === "songs" && target.count === 1)
  const songs = target.music.known ?? (alone ? await target.music.load() : [])
  const wear = (light?: string) => useMenu.getState().menu?.n === n && useMenu.setState({ look: { songs, light } })
  if (!songs.length) return
  const { thumbUrl, hue } = toSceneCover(songs[0])
  // a lettered sleeve has its colour at once
  wear(thumbUrl ? undefined : `oklch(.7 .12 ${hue})`)
  if (thumbUrl) wear(rgb((await paletteFor(thumbUrl)).c1))
}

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
    look: { songs: [] },
  })
  // without its cover the menu says and does the same
  if (target.kind !== "setting") dress(count, target).catch(() => {})
}

export function closeMenu(restore = true): void {
  const menu = useMenu.getState().menu
  if (!menu) return
  menu.mark?.removeAttribute("data-menu-open")
  useMenu.setState({ menu: null })
  if (restore) menu.back?.focus({ preventScroll: true })
}
