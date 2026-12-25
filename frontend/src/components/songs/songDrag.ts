/* Songs taken from a list with the pointer, to be let go over a playlist in the side bar. The rows never listen to this
   store: they are not drawn again while the pointer moves. */
import type { PointerEvent as Press } from "react"
import { create } from "zustand"
import { addToPlaylist } from "@/components/menu/actions"
import { swallowClick } from "@/components/menu/menuProps"
import type { Target } from "@/components/menu/types"
import { errorMessage } from "@/lib/errorMessage"
import { prefersStill } from "@/lib/prefersStill"
import { toast } from "@/lib/toast"
import { usePlaylistStore } from "@/stores/playlistStore"
import type { Playlist } from "@/types"

/** px a press moves before it takes the songs along */
const SLACK = 6
export const FADE_MS = 150
/** px from the upper and lower edge of the side bar's list where it scrolls, and px a second at the edge itself */
const EDGE = 40
const SPEED = 600
/** What a row has of its own; the grip that sorts a playlist has the role of a button. */
const OWN = 'button, a, input, [role="button"], [role="checkbox"]'

interface SongDrag {
  held: { text: string; x: number; y: number } | null
  /** let go, and fading */
  leaving: boolean
  /** the playlist under the pointer */
  over: Playlist | null
}

export const useSongDrag = create<SongDrag>(() => ({ held: null, leaving: false, over: null }))

let fading: ReturnType<typeof setTimeout> | undefined

function fadeOut() {
  const gone = () => useSongDrag.setState({ held: null, leaving: false })
  useSongDrag.setState({ leaving: true, over: null })
  if (prefersStill()) gone()
  else fading = setTimeout(gone, FADE_MS)
}

/** How hard a list is pulled by a pointer at `y`: -1 at its upper edge, 1 at its lower one, 0 away from both. */
export function edgePull(box: { top: number; bottom: number }, y: number): number {
  const up = box.top + EDGE - y
  const down = y - (box.bottom - EDGE)
  return up > 0 ? -Math.min(up / EDGE, 1) : down > 0 ? Math.min(down / EDGE, 1) : 0
}

/** A press on a song's row: moved, it takes along the songs that `wanted` gives, the same ones the row's menu is about. */
export function pressSongs(press: Press, wanted: () => Target): void {
  if (press.button !== 0 || !press.isPrimary || press.pointerType === "touch") return
  if ((press.target as Element).closest(OWN)) return
  const { pointerId, clientX, clientY } = press
  const listening = new AbortController()
  const on = { capture: true, signal: listening.signal }
  let songs: Extract<Target, { kind: "songs" }> | null = null
  let text = ""
  let at = { x: clientX, y: clientY }
  let frame = 0
  let rolledAt = 0

  /** The side bar's list under the pointer. */
  const look = () => {
    const under = document.elementFromPoint(at.x, at.y)
    const id = Number(under?.closest<HTMLElement>("[data-playlist]")?.dataset.playlist)
    const over = usePlaylistStore.getState().playlists.find((p) => p.id === id) ?? null
    useSongDrag.setState({ held: { text, ...at }, leaving: false, over })
    return under?.closest("[data-playlists]")
  }
  const roll = (now: number) => {
    frame = 0
    const list = look()
    const pull = list ? edgePull(list.getBoundingClientRect(), at.y) : 0
    const ms = rolledAt ? Math.min(now - rolledAt, 50) : 16
    rolledAt = now
    if (!list || !pull) return
    const was = list.scrollTop
    // never less than a whole px, which some browsers would round away
    list.scrollTop += Math.sign(pull) * Math.ceil((Math.abs(pull) * SPEED * ms) / 1000)
    if (list.scrollTop === was) return
    look()
    frame = requestAnimationFrame(roll)
  }

  const take = (): boolean => {
    const target = wanted()
    if (target.kind !== "songs") return false
    songs = target
    text = target.count === 1 ? target.music.known?.[0]?.title || "Untitled" : `${target.count} songs`
    clearTimeout(fading)
    // no entry on the way shows its buttons, and the pointer is followed outside the window
    document.body.setPointerCapture(pointerId)
    const letClicks = swallowClick()
    // let go where the window did not see it, no click came: the next one is a person's
    window.addEventListener("pointerdown", () => letClicks?.(), { capture: true, once: true })
    return true
  }
  const end = () => {
    listening.abort()
    cancelAnimationFrame(frame)
    if (songs) fadeOut()
  }

  const mine = (e: PointerEvent) => e.pointerId === pointerId
  const move = (e: PointerEvent) => {
    if (!mine(e)) return
    if (!(e.buttons & 1)) return end()
    at = { x: e.clientX, y: e.clientY }
    if (!songs && (Math.hypot(at.x - clientX, at.y - clientY) < SLACK || !take())) return
    if (look() && !frame) {
      rolledAt = 0
      frame = requestAnimationFrame(roll)
    }
  }
  const up = (e: PointerEvent) => {
    if (!mine(e)) return
    if (songs) {
      at = { x: e.clientX, y: e.clientY }
      look()
      const { over } = useSongDrag.getState()
      if (over) void addToPlaylist(songs, over).catch((e: unknown) => toast.error(errorMessage(e) ?? "That did not work"))
    }
    end()
  }
  const key = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || !songs) return
    // this press of Escape is the drag's: the ticks and the page stay
    e.preventDefault()
    e.stopImmediatePropagation()
    end()
  }
  window.addEventListener("pointermove", move, on)
  window.addEventListener("pointerup", up, on)
  window.addEventListener("pointercancel", (e) => mine(e) && end(), on)
  window.addEventListener("contextmenu", end, on)
  window.addEventListener("keydown", key, on)
  // not while it is captured: a field that loses the focus would count too
  window.addEventListener("blur", end, { signal: listening.signal })
}
