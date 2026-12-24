/* "Show in list": goes to the list the playing song plays from, and says which row that list is to show. */
import { create } from "zustand"
import { useMenu } from "@/components/menu/store"
import { listOf, type ListPlace } from "@/lib/playPlace"
import { stage } from "@/night/appStage"
import { usePlayerStore } from "@/stores/playerStore"
import { usePlaylistStore } from "@/stores/playlistStore"
import { useSmartPlaylistStore } from "@/stores/smartPlaylistStore"
import { useSongStore } from "@/stores/songStore"

interface Reveal {
  songId: number
  place: ListPlace
  n: number
}

export const useReveal = create<{ reveal: Reveal | null }>(() => ({ reveal: null }))

/** How long a list may take to bring the song before the asking is forgotten. */
const PATIENCE = 10_000
let asked = 0

export function clearReveal(n: number): void {
  if (useReveal.getState().reveal?.n === n) useReveal.setState({ reveal: null })
}

export function listOfPlaying(): ListPlace | null {
  const { currentSong, queueFrom, queuePlaylistId } = usePlayerStore.getState()
  if (!currentSong) return null
  return listOf(currentSong, queueFrom, queuePlaylistId, {
    playlist: (id) => usePlaylistStore.getState().playlists.some((p) => p.id === id),
    smart: (id) => useSmartPlaylistStore.getState().smartPlaylists.some((p) => p.id === id),
  })
}

type View = ReturnType<typeof useSongStore.getState>["view"]

/** Whether `view` is the page that lists `place`. */
export function isAt(view: View, place: ListPlace): boolean {
  switch (place.kind) {
    case "playlist":
      return view.kind === "playlist" && view.playlistId === place.id
    case "smart":
      return view.kind === "smart-playlist" && view.playlistId === place.id
    case "album":
      return view.kind === "albums"
    case "folder":
      return view.kind === "folders"
    case "all-songs":
      return view.kind === "all-songs"
  }
}

function goTo(place: ListPlace): void {
  const { view, setView, sourceFilter, setSourceFilter } = useSongStore.getState()
  if (place.kind === "album") useMenu.setState({ visit: { album: place.name, by: place.by } })
  if (place.kind === "folder") useMenu.setState({ visit: { folder: place.path } })
  if (place.kind === "all-songs" && sourceFilter !== null) setSourceFilter(null)
  // asking for the page that is there would scroll it to its top and close an album
  if (isAt(view, place)) return
  if (place.kind === "playlist") setView({ kind: "playlist", playlistId: place.id })
  else if (place.kind === "smart") setView({ kind: "smart-playlist", playlistId: place.id })
  else setView({ kind: place.kind === "album" ? "albums" : place.kind === "folder" ? "folders" : "all-songs" })
}

export function showInList(): void {
  const song = usePlayerStore.getState().currentSong
  const place = listOfPlaying()
  if (!song || !place) return
  stage.lift(false)
  const n = ++asked
  // first, so that a search or filter that hides rows is taken back before the page draws them
  useReveal.setState({ reveal: { songId: song.id, place, n } })
  goTo(place)
  setTimeout(() => clearReveal(n), PATIENCE)
}
