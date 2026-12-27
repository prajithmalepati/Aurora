/* Playing a long list: a mix, All Songs or the history. It can hold 20 000 songs, so it starts with a few and the rest
   join the queue behind its back. */
import { api } from "@/lib/api"
import type { PlayPlace } from "@/lib/playPlace"
import { toast } from "@/lib/toast"
import { isPlayable, shuffleArray, usePlayerStore } from "@/stores/playerStore"
import { useSongStore } from "@/stores/songStore"
import type { Song } from "@/types"
import type { HistoryPage } from "@/types/history"

/** enough to start with, and quick to come */
export const FIRST_BATCH = 200
/** the server's limit for POST /songs/by-ids */
export const BATCH = 5000

/** raised with every mix that is started, so that an older one stops loading */
let latest = 0

/** The playable songs among `ids`, in the order of `ids`. */
async function songsOf(ids: number[]): Promise<Song[]> {
  const response = await api.post<{ data: Song[] }>("/songs/by-ids", { ids })
  const byId = new Map(response.data.map((s) => [s.id, s]))
  return ids.flatMap((id) => byId.get(id) ?? []).filter(isPlayable)
}

/** The first playable songs at or after `from`, or failing that before it. */
export async function firstSongs(ids: number[], from: number): Promise<{ songs: Song[]; start: number; end: number } | null> {
  for (const [first, last] of [[from, ids.length], [0, from]]) {
    for (let start = first; start < last; start += FIRST_BATCH) {
      const end = Math.min(last, start + FIRST_BATCH)
      const songs = await songsOf(ids.slice(start, end))
      if (songs.length) return { songs, start, end }
    }
  }
  return null
}

const player = () => usePlayerStore.getState()

/** A new load. Its `stale` says whether something else has been started since. */
export function newLoad() {
  const mine = ++latest
  let queue = player().queueSeq
  return {
    stale: () => mine !== latest || player().queueSeq !== queue,
    /** play, and take the queue this makes as the load's own */
    play: (song: Song, songs: Song[], playlistId?: number | null, from?: PlayPlace, at?: number) => {
      player().playSong(song, songs, playlistId, at, from)
      queue = player().queueSeq
    },
  }
}

/** Add `ids` around the queue: those from `end` on behind it, those before `start` ahead of it. */
async function bringIn(ids: number[], start: number, end: number, stale: () => boolean): Promise<void> {
  for (let from = end; from < ids.length; from += BATCH) {
    const songs = await songsOf(ids.slice(from, from + BATCH))
    if (stale()) return
    player().extendQueue([], songs)
  }
  // what stands before, nearest first, so that the queue stays in order
  for (let to = start; to > 0; to -= BATCH) {
    const songs = await songsOf(ids.slice(Math.max(0, to - BATCH), to))
    if (stale()) return
    player().extendQueue(songs, [])
  }
}

async function playFrom(
  ids: number[],
  from: number,
  load: ReturnType<typeof newLoad>,
  nothing = "No playable songs in this mix",
): Promise<void> {
  const first = await firstSongs(ids, from)
  if (load.stale()) return
  if (!first) {
    toast.error(nothing)
    return
  }
  load.play(first.songs[0], first.songs)
  await bringIn(ids, first.start, first.end, load.stale)
}

function report(error: unknown): void {
  toast.error(error instanceof Error ? error.message : "Could not load the songs")
}

/** Play `ids` as the queue, beginning with the one at `from`. */
export async function playMix(ids: number[], from = 0): Promise<void> {
  const load = newLoad()
  try {
    await playFrom(ids, from, load)
  } catch (error) {
    if (!load.stale()) report(error)
  }
}

/** The list `GET /api/songs` pages through: what `songStore` sends for it. */
export interface SongListParams {
  search?: string
  source?: string
  sort: string
  order: "asc" | "desc"
}

/** The ids of the whole list, in its order. */
async function listIds({ search, source, sort, order }: SongListParams): Promise<number[]> {
  const query = new URLSearchParams({ ids_only: "true", sort, order })
  if (search) query.set("search", search)
  if (source) query.set("source", source)
  return (await api.get<{ data: number[] }>(`/songs?${query}`)).data
}

/** Play All Songs: the whole list, not only the pages on screen. `from` is the pressed song. */
export async function playAllSongs(
  params: SongListParams,
  { from, shuffle = false }: { from?: Song; shuffle?: boolean } = {},
): Promise<void> {
  const load = newLoad()
  const pressed = from && isPlayable(from) ? from : undefined
  // before anything is fetched: the pressed song is already here
  if (pressed) load.play(pressed, [pressed])
  try {
    const ids = await listIds(params)
    if (load.stale()) return
    if (!pressed) return await playFrom(shuffle ? shuffleArray(ids) : ids, 0, load, "No playable songs here")
    if (shuffle) return await bringIn(shuffleArray(ids.filter((id) => id !== pressed.id)), 0, 0, load.stale)
    const at = ids.indexOf(pressed.id)
    // a song that has left the list leads it
    await bringIn(ids, Math.max(at, 0), at + 1, load.stale)
  } catch (error) {
    if (!load.stale()) report(error)
  }
}

/** All Songs as it stands, with its search, source and order. */
export function playListed(how: Parameters<typeof playAllSongs>[1] = {}): Promise<void> {
  const { lastSearch, lastSourceFilter, sortField, sortOrder } = useSongStore.getState()
  return playAllSongs({ search: lastSearch, source: lastSourceFilter, sort: sortField, order: sortOrder }, how)
}

interface AlbumName {
  album_name: string
  album_artist: string
}

/** Play albums one after another, each in its own order; shuffled, it is the albums that are mixed. */
export async function playAlbums(albums: AlbumName[], { shuffle = false } = {}): Promise<void> {
  const load = newLoad()
  try {
    // all at once: there can be thousands
    const { data } = await api.get<{ data: (AlbumName & { song_ids: number[] })[] }>("/albums?song_ids=true")
    if (load.stale()) return
    const key = ({ album_name, album_artist }: AlbumName) => JSON.stringify([album_name, album_artist])
    const songs = new Map(data.map((album) => [key(album), album.song_ids]))
    const ids = (shuffle ? shuffleArray(albums) : albums).flatMap((album) => songs.get(key(album)) ?? [])
    await playFrom(ids, 0, load, "No playable songs here")
  } catch (error) {
    if (!load.stale()) report(error)
  }
}

/** the server's limit for one page of GET /history */
const HISTORY_PAGE = 200

/** The songs of the plays older than `before`, every page of them. */
async function olderPlays(before: number | null, stale: () => boolean): Promise<Song[]> {
  const songs: Song[] = []
  while (before !== null && !stale()) {
    const page = await api.get<HistoryPage>(`/history?limit=${HISTORY_PAGE}&before=${before}`)
    songs.push(...page.data.map((e) => e.song))
    before = page.data.length < HISTORY_PAGE ? null : page.meta.next_before
  }
  return songs
}

/** Play the history: the `loaded` plays from the one at `at` that can play, with the older ones behind them.
    Shuffled, it is every song ever played, each once. */
export async function playHistory(
  loaded: Song[],
  before: number | null,
  { at, shuffle = false }: { at?: number; shuffle?: boolean } = {},
): Promise<void> {
  const load = newLoad()
  const first = shuffle ? -1 : loaded.findIndex((s, i) => i >= (at ?? 0) && isPlayable(s))
  // what is on screen need not wait for the rest
  if (first >= 0) load.play(loaded[first], loaded, null, undefined, at === undefined ? undefined : first)
  try {
    const older = await olderPlays(before, load.stale)
    if (load.stale()) return
    if (first >= 0) return player().extendQueue([], older.filter(isPlayable))
    // a song heard five times is still one song
    const each = () => shuffleArray([...new Map([...loaded, ...older].map((s) => [s.id, s])).values()])
    const songs = (shuffle ? each() : older).filter(isPlayable)
    if (songs.length) load.play(songs[0], songs)
    else toast.error("No playable songs here")
  } catch (error) {
    if (!load.stale()) report(error)
  }
}
