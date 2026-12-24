/* The window's queue as Android's player wants it, and the player's word taken back into the window. Pure. */
import { sourceOf } from "@/lib/songSource"
import type { Song } from "@/types"

/** A song in the player's list. No address carries the server's key: the player sends it as a header. */
export interface NativeItem {
  /** Which copy of which song: it says where in the window's queue the player is. */
  key: string
  songId: number
  url: string
  title: string
  artist: string
  album: string
  art: string
  /** The loudness factor of the song, before the volume the user set. */
  gain: number
  startMs: number
  endMs: number
  /** The length a cut song counts by for a listen; 0 for a whole one. */
  spanS: number
}

export interface NativeState {
  key: string | null
  /** The place in the whole song, also for a cut one. */
  positionMs: number
  playing: boolean
  /** The list was played to its end. */
  ended: boolean
  /** A sleep timer stopped it. */
  slept: boolean
}

export interface QueueSnapshot {
  queue: Song[]
  queueIndex: number
  repeatMode: "none" | "all" | "one"
  currentSong: Song | null
  queueHistory: Song[]
}

export interface PlanOptions {
  base: string
  gainMode: "off" | "track" | "album"
  respectTrims: boolean
}

/** A list this long goes over to the player whole; of a longer one a part around the current song. */
const PART = 600
const STEP = 200
const HISTORY = 100

export function keysOf(queue: Song[]): string[] {
  const seen = new Map<number, number>()
  return queue.map(({ id }) => {
    const copy = seen.get(id) ?? 0
    seen.set(id, copy + 1)
    return `${id}#${copy}`
  })
}

export function levelOf(song: Song, mode: PlanOptions["gainMode"]): number {
  if (mode === "off") return 1
  const db = mode === "album" ? (song.replaygain_album_gain ?? song.replaygain_track_gain) : song.replaygain_track_gain
  return db == null ? 1 : Math.pow(10, db / 20)
}

/** The sidecar's path to the sound; null for an add-on song, whose address has to be asked for first. */
function soundPath(song: Song): string | null {
  const { kind } = sourceOf(song.source)
  if (song.file_path && kind === "file") return `/api/songs/${song.id}/stream`
  return kind === "server" ? `/api/songs/${song.id}/remote-stream` : null
}

function cutsOf(song: Song, respect: boolean): Pick<NativeItem, "startMs" | "endMs" | "spanS"> {
  const startMs = respect ? Math.max(0, song.start_time_ms ?? 0) : 0
  const full = (song.duration ?? 0) * 1000
  const asked = respect ? (song.end_time_ms ?? 0) : 0
  const endMs = asked > startMs && (!full || asked < full) ? asked : 0
  const spanMs = (endMs || full) - startMs
  return { startMs, endMs, spanS: full && Math.abs(full - spanMs) > 500 ? spanMs / 1000 : 0 }
}

function itemOf(song: Song, key: string, path: string, options: PlanOptions): NativeItem {
  const art = song.album_art_path ? `${options.base}/api/album-art/${encodeURIComponent(song.album_art_path)}` : ""
  return {
    key,
    songId: song.id,
    url: `${options.base}${path}`,
    title: song.title ?? "",
    artist: song.artist ?? "",
    album: song.album ?? "",
    art,
    gain: levelOf(song, options.gainMode),
    ...cutsOf(song, options.respectTrims),
  }
}

/** The places of the queue that go over, in order. The part moves in steps, not with every song. */
function partOf(length: number, index: number, round: boolean): number[] {
  if (length <= PART) return Array.from({ length }, (_, i) => i)
  const from = Math.floor(index / STEP) * STEP - STEP / 2
  if (round) return Array.from({ length: PART }, (_, i) => (from + i + length) % length)
  const start = Math.max(0, from)
  return Array.from({ length: Math.min(PART, length - start) }, (_, i) => start + i)
}

export function planQueue(now: QueueSnapshot, options: PlanOptions): { items: NativeItem[]; index: number } {
  const current = now.queue[now.queueIndex]
  // better silent than another song in place of the chosen one
  if (current && !soundPath(current)) return { items: [], index: 0 }
  const keys = keysOf(now.queue)
  const items: NativeItem[] = []
  let index = 0
  for (const place of partOf(now.queue.length, now.queueIndex, now.repeatMode === "all")) {
    const song = now.queue[place]
    const path = soundPath(song)
    if (!path) continue
    if (place === now.queueIndex) index = items.length
    items.push(itemOf(song, keys[place], path, options))
  }
  return { items, index }
}

/** The history after the player moved from one place of the queue to another without the window. */
function historyAfter(now: QueueSnapshot, to: number): Song[] {
  const { queue, queueIndex: from, queueHistory } = now
  if (to === from - 1 && queueHistory.at(-1)?.id === queue[to].id) return queueHistory.slice(0, -1)
  let passed: Song[] = []
  if (to > from) passed = queue.slice(from, to)
  else if (now.repeatMode === "all") passed = [...queue.slice(from), ...queue.slice(0, to)]
  return [...queueHistory, ...passed].slice(-HISTORY)
}

export interface Adopted {
  seek: number
  isPlaying: boolean
  duration: number
  currentSong?: Song
  queueIndex?: number
  queueHistory?: Song[]
}

/** What the window has to take over from the player; null where the player's song is not in the window's queue. */
export function adopt(state: NativeState, now: QueueSnapshot): Adopted | null {
  const at = state.key === null ? -1 : keysOf(now.queue).indexOf(state.key)
  if (at < 0) return null
  const song = now.queue[at]
  const place = { seek: state.positionMs / 1000, isPlaying: state.playing, duration: song.duration ?? 0 }
  if (at === now.queueIndex && now.currentSong?.id === song.id) return place
  return { ...place, currentSong: song, queueIndex: at, queueHistory: historyAfter(now, at) }
}
