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

/** The guests among songs that were saved with the queue, made anew: what was saved is not to be trusted. */
export function readGuests(saved: unknown): Song[] {
  if (!Array.isArray(saved)) return []
  const text = (value: unknown) => (typeof value === "string" ? value : null)
  return saved.flatMap((s: Partial<Record<keyof Song, unknown>> | null) => {
    const [id, title, artist, source] = [text(s?.external_id), text(s?.title), text(s?.artist), text(s?.source)]
    if (!s || !id || title === null || artist === null || !source?.startsWith("addon:")) return []
    return guestOf(source.slice("addon:".length), {
      id,
      title,
      artist,
      album: text(s.album),
      duration: typeof s.duration === "number" ? s.duration : null,
      artworkURL: text(s.artwork_url),
      format: text(s.file_format),
    })
  })
}
