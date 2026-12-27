/* What the system shows as "now playing", and its media keys, for the songs that Aurora's own engine plays. The web view
   gives these only to sound the page makes itself, so then the shell does it (`src-tauri/src/media/`) and the page
   (`useMediaSession`) shows nothing: there are never two entries. */
import { invoke } from "@tauri-apps/api/core"
import { listen } from "@tauri-apps/api/event"
import { create } from "zustand"
import { onAndroid } from "@/lib/android"
import { getBaseUrl } from "@/lib/api"
import { coverAddress } from "@/lib/songSource"
import { usePlayerStore } from "@/stores/playerStore"
import { useSettingsStore } from "@/stores/settingsStore"
import type { Song } from "@/types"

/** The song that last began to sound, and whether the shell made its sound. */
interface Heard {
  songId: string
  byShell: boolean
}

export const useShellMedia = create<{ heard: Heard | null; shows: boolean }>(() => ({ heard: null, shows: false }))

/** Told by the player whenever the engine of the current song starts to sound. */
export function heardFrom(songId: string, byShell: boolean): void {
  useShellMedia.setState({ heard: { songId, byShell } })
}

export type Button = { action: "play" | "pause" | "toggle" | "next" | "previous" } | { action: "seek"; to: number }

/** What the shell is told (`NowPlaying` in `media/playing.rs`). */
export interface NowPlaying {
  id: number
  title: string
  artist: string
  album: string
  /** Its cover's path on the sidecar, without a token. */
  cover: string | null
  playing: boolean
  position: number
  duration: number
}

export interface Told {
  now: NowPlaying
  /** When, in milliseconds. */
  at: number
}

/** Whether the shell shows the song; `before` says whether it shows one now. */
export function shellShows(
  before: boolean,
  song: Pick<Song, "id" | "file_path"> | null,
  heard: Heard | null,
  { ownEngine, isCrossfading }: { ownEngine: boolean; isCrossfading: boolean },
): boolean {
  if (!song || !heard) return false
  const own =
    heard.songId === String(song.id)
      ? heard.byShell
      // not heard yet: the entry stays for a song the same engine will play
      : before && ownEngine && !!song.file_path
  // while a song of the page still fades out, its player keeps the page's entry
  return own && (before || !isCrossfading)
}

/** The cover's address without a token: whoever asks for it sends that as a header. */
export function coverOf(song: Song): string | undefined {
  return song.album_art_path
    ? `${getBaseUrl()}/api/album-art/${encodeURIComponent(song.album_art_path)}?size=480`
    : coverAddress(song, 480)
}

export function nowPlaying(song: Song, player: { isPlaying: boolean; seek: number; duration: number }): NowPlaying {
  return {
    id: song.id,
    title: song.title,
    artist: song.artist ?? "",
    album: song.album ?? "",
    // the sidecar may come back on another port: the shell knows where it is
    cover: coverOf(song)?.slice(getBaseUrl().length) ?? null,
    playing: player.isPlaying,
    position: player.seek || 0,
    duration: player.duration || song.duration || 0,
  }
}

/** Where the song has got to if nothing has happened since the shell was told. */
export function placeBy({ now, at }: Told, time: number): number {
  const place = now.position + (now.playing ? (time - at) / 1000 : 0)
  return now.duration > 0 ? Math.min(place, now.duration) : place
}

/** A place this far from where the shell expects it is a jump. */
const JUMP_S = 1

/** Whether the shell has to be told; it counts the seconds of a playing song itself. */
export function isNews(told: Told | null | undefined, now: NowPlaying | null, time: number): boolean {
  if (told === undefined) return true
  if (!told || !now) return (told === null) !== (now === null)
  const keys = Object.keys(now) as (keyof NowPlaying)[]
  return (
    keys.some((key) => key !== "position" && now[key] !== told.now[key]) ||
    Math.abs(now.position - placeBy(told, time)) > JUMP_S
  )
}

/** Keeps the shell told, and hands on its buttons. Nothing happens outside the shell. */
export function connectShellMedia(press: (button: Button) => void): () => void {
  // on a phone the player itself has the entry and the buttons
  if (onAndroid || typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) return () => {}
  // undefined: a page before a reload may have left a song there
  let told: Told | null | undefined
  let seek = NaN
  let sending: Promise<unknown> = Promise.resolve()

  const look = () => {
    const player = usePlayerStore.getState()
    const { heard, shows } = useShellMedia.getState()
    const song = player.currentSong
    const shown = shellShows(shows, song, heard, {
      ownEngine: useSettingsStore.getState().audioEngine === "native",
      isCrossfading: player.isCrossfading,
    })
    if (shown !== shows) useShellMedia.setState({ shows: shown })

    const time = Date.now()
    const now = shown && song ? nowPlaying(song, player) : null
    // the store's place is only as new as its last change
    if (now && told && told.now.id === now.id && player.seek === seek) now.position = placeBy(told, time)
    seek = player.seek
    if (!isNews(told, now, time)) return
    told = now && { now, at: time }
    sending = sending.then(() => invoke("media_show", { now })).catch(() => {})
  }

  look()
  const stops = [usePlayerStore.subscribe(look), useShellMedia.subscribe(look)]
  const deaf = listen<Button>("aurora-media", (e) => press(e.payload)).catch(() => () => {})
  return () => {
    for (const stop of stops) stop()
    void deaf.then((stop) => stop())
  }
}
