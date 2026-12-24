/* Back on a phone: it closes what lies on top, then goes to the page before. What closes something is Escape, as on a
   computer; this only says where to press it, and keeps the pages that were left. */
import { OVER, SIDE_PANEL, TICKS } from "@/lib/openLayers"
import { useStage } from "@/night/stage"
import { usePhoneStore } from "@/stores/phoneStore"
import { usePlaylistStore } from "@/stores/playlistStore"
import { useSongStore } from "@/stores/songStore"

interface Place {
  view: ReturnType<typeof useSongStore.getState>["view"]
  searching: boolean
}

/** As many pages as anyone walks back through. */
const KEPT = 30
const left: Place[] = []
let here: Place

const now = (): Place => ({ view: useSongStore.getState().view, searching: usePhoneStore.getState().searching })
const same = (a: Place, b: Place) => JSON.stringify(a) === JSON.stringify(b)

/** Keep every page that is left, from now on. */
export function keepPlaces(): () => void {
  left.length = 0
  here = now()
  // once both stores are done: a press on the bar at the bottom changes one and then the other
  const moved = () =>
    queueMicrotask(() => {
      const next = now()
      if (same(next, here)) return
      left.push(here)
      if (left.length > KEPT) left.shift()
      here = next
    })
  const stop = [useSongStore.subscribe(moved), usePhoneStore.subscribe(moved)]
  return () => stop.forEach((s) => s())
}

/** Escape where it would come from; true if something there took it as its own. */
function escape(over?: Element): boolean {
  const focus = document.activeElement
  const at = over ? (focus && over.contains(focus) ? focus : over) : (focus ?? document.body)
  return !at.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true, cancelable: true }))
}

const gone = ({ view }: Place) =>
  view.kind === "playlist" && !usePlaylistStore.getState().playlists.some((p) => p.id === view.playlistId)

function pageBefore(): boolean {
  let place = left.pop()
  while (place && (gone(place) || same(place, here))) place = left.pop()
  if (!place) return false
  here = place
  useSongStore.getState().setView(place.view)
  usePhoneStore.setState({ library: false, searching: place.searching })
  return true
}

/** One press of Back. False: there is nothing left to close, and the app is left. */
export function back(): boolean {
  const over = [...document.querySelectorAll(`${OVER}, [data-popup]`)].pop()
  if (over) {
    escape(over)
    return true
  }
  // the queue, then the song page
  if (document.querySelector(SIDE_PANEL) || useStage.getState().lifted) {
    escape()
    return true
  }
  if (usePhoneStore.getState().library) {
    usePhoneStore.setState({ library: false })
    return true
  }
  // rows being ticked say nothing when they take it
  const ticking = !!document.querySelector(TICKS)
  if (escape() || ticking) return true
  return pageBefore()
}
