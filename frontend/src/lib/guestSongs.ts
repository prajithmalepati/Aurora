/* Songs of a source Aurora brings along that play without being in the library. The player takes them as it takes any
   song; their ids are below zero, where the library has none, and always the same for the same song. */
import type { AddonSearchTrack, Song } from "@/types"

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

/** Not in the library: found at a source just now, or known to the history only. */
export const isGuest = (song: { id: number; guest?: boolean }) => song.id < 0 || song.guest === true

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

/** Its names as the server takes them. */
export function saidToBe({ id, title, artist, album, duration, artworkURL }: AddonSearchTrack) {
  return { external_id: id, title, artist, album, duration: duration == null ? null : Math.round(duration), artwork_url: artworkURL }
}
