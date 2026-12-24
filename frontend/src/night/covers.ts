/* Which picture a song has, and which pictures the scene should hold. */
import { getBaseUrl, withToken } from "@/lib/api"
import { coverSrc } from "@/lib/songSource"
import { phoneShape } from "@/lib/phone"
import type { Song } from "@/types"
import type { SceneCover } from "./scene"
import type { ShelfSongs } from "./shelf"

export type CoverSong = Pick<
  Song,
  "id" | "title" | "artist" | "album" | "album_artist" | "album_art_path" | "artwork_url" | "source"
>

export interface CoverUrls {
  /** the same album has the same id; a song without an album is its own cover */
  id: string
  thumbUrl: string | null
  heroUrl: string | null
}

export const MAX_COVERS = 600
/** a phone holds fewer pictures: its graphics memory is small, and few covers are in sight */
export const coverLimit = () => (phoneShape() ? 240 : MAX_COVERS)

let named: (songId: number) => string | undefined = () => undefined

/** The wall groups albums by more than the names on one song. Once the library index is there, every part of the
 *  scene names a library song's cover as the wall does. */
export function nameCovers(names: (songId: number) => string | undefined): void {
  named = names
}

export const coverId = (song: CoverSong) =>
  named(song.id) ??
  (song.album ? `album:${song.album_artist || song.artist}\u0000${song.album}` : `song:${song.id}`)

/** The base and the token are read now: the server can come back on another port. */
export function coverUrls(song: CoverSong): CoverUrls {
  const id = coverId(song)
  if (song.album_art_path) {
    const url = `${getBaseUrl()}/api/album-art/${encodeURIComponent(song.album_art_path)}`
    return { id, thumbUrl: withToken(`${url}?size=160`), heroUrl: withToken(`${url}?size=480`) }
  }
  return { id, thumbUrl: coverSrc(song, 160) ?? null, heroUrl: coverSrc(song, 480) ?? null }
}

/** hue of a lettered sleeve: any, but always the same one */
const hueOf = (text: string) => [...text].reduce((h, c) => (h * 31 + c.codePointAt(0)!) % 360, 7)

export function toSceneCover(song: CoverSong): SceneCover {
  const urls = coverUrls(song)
  const letter = [...(song.album || song.title || "?")][0].toUpperCase()
  return { ...urls, letter, hue: hueOf(urls.id) }
}

/** The songs of a page for the covers above its list. A long list names only the covers that are looked at. */
export function shelfOf(songs: CoverSong[]): ShelfSongs {
  const covers = new Map<number, SceneCover>()
  return {
    length: songs.length,
    id: (i) => songs[i].id,
    cover: (i) => {
      let cover = covers.get(i)
      if (!cover) covers.set(i, (cover = toSceneCover(songs[i])))
      return cover
    },
  }
}

/** songs before and after the current one that stand in Now Playing */
const BEHIND = 3
const AHEAD = 6

/** The songs of the queue that Now Playing can stand up, nearest first. */
export function nearSongs<T>(queue: T[], index: number, loop = false): T[] {
  const near: T[] = []
  const at = (i: number) => (loop && queue.length ? queue[((i % queue.length) + queue.length) % queue.length] : queue[i])
  for (let d = 0; d <= AHEAD; d++) {
    const next = at(index + d)
    const last = d && d <= BEHIND ? at(index - d) : undefined
    if (next) near.push(next)
    if (last) near.push(last)
  }
  return near
}

/** The distinct covers of the queue, from `start` round to where it began. */
export function distinct(queue: CoverSong[], start: number, limit: number): SceneCover[] {
  const found = new Map<string, SceneCover>()
  for (let i = 0; i < queue.length; i++) {
    const song = queue[(start + i) % queue.length]
    const held = found.get(coverId(song))
    if (held?.thumbUrl) continue
    if (!held && found.size >= limit) continue
    found.set(coverId(song), toSceneCover(song))
  }
  return [...found.values()]
}

/** The covers to hold for a queue: all of them up to 600. A longer queue keeps the set it had for as long as the
 *  current song's surroundings are in it, so that pictures are not loaded again with every song. */
export function pickCovers(queue: CoverSong[], index: number, previous: SceneCover[], loop = false): SceneCover[] {
  const all = distinct(queue, 0, Infinity)
  const limit = coverLimit()
  if (all.length <= limit) return all
  const byId = new Map(all.map((c) => [c.id, c]))
  const near = nearSongs(queue, index, loop).map(coverId)
  const had = new Set(previous.map((c) => c.id))
  if (previous.length === limit && near.every((id) => had.has(id)) && previous.every((c) => byId.has(c.id))) {
    return previous.map((c) => byId.get(c.id)!)
  }
  const start = loop ? (index - BEHIND + queue.length) % queue.length : Math.max(0, index - BEHIND)
  return distinct(queue, start, limit)
}
