/* Songs of a source Aurora brings along that play without being in the library. The player takes them as it takes any
   song; their ids are below zero, where the library has none, and always the same for the same song. */
import type { AddonSearchTrack, Song, WaitingSong } from "@/types"

/** 53 bits of the text (cyrb53). */
function hash(text: string): number {
  let a = 0xdeadbeef
  let b = 0x41c6ce57
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    a = Math.imul(a ^ code, 2654435761)
    b = Math.imul(b ^ code, 1597334677)
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909)
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909)
  return 4294967296 * (2097151 & b) + (a >>> 0)
}

export const isGuest = (song: { id: number }) => song.id < 0

export function guestOf(addonId: string, track: AddonSearchTrack): Song {
  const source = `addon:${addonId}`
  return {
    id: -1 - hash(`${source}/${track.id}`),
    title: track.title,
    artist: track.artist,
    album: track.album ?? null,
    duration: track.duration ?? null,
    file_path: null,
    file_format: track.format ?? null,
    artwork_url: track.artworkURL ?? null,
    source,
    external_id: track.id,
    tags: [],
    playlists: [],
    created_at: "",
    updated_at: "",
  }
}

/** What stands before a waiting row's id, as the sidecar knows it: which song it is there, the source has to find first. */
const ROW = "row:"

/** One the listener chose for the row is that song and no other: nothing kept of another one's sound is played for it. */
export const guestOfRow = (addonId: string, { id, title, artist, album, duration, outside }: WaitingSong) =>
  guestOf(addonId, { id: outside?.chosen ? outside.id : `${ROW}${id}`, title, artist, album, duration, artworkURL: outside?.cover })

export const isOfRow = (song: Song) => isGuest(song) && !!song.external_id?.startsWith(ROW)

/** Back to what its source called it. */
export const trackOf = (song: Song): { addonId: string; track: AddonSearchTrack } => ({
  addonId: song.source.slice("addon:".length),
  track: {
    id: song.external_id ?? "",
    title: song.title,
    artist: song.artist,
    album: song.album,
    duration: song.duration,
    artworkURL: song.artwork_url,
    format: song.file_format,
  },
})
