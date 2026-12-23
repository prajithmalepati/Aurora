/* Generated libraries for the tests. */
import type { LibraryIndexData } from "../index"

export interface Song {
  id?: number
  title?: string | null
  artist?: string | null
  album?: string | null
  album_artist?: string | null
  year?: number | null
  genre?: string | null
  duration?: number | null
  art?: string | null
  artwork_url?: string | null
  color?: string | null
  disc?: number | null
  track?: number | null
  tags?: number[]
  playlists?: number[]
}

export function library(songs: Song[], tags: string[] = [], playlists: string[] = []): LibraryIndexData {
  const column = <K extends keyof Song>(key: K) => songs.map((s) => (s[key] ?? null) as NonNullable<Song[K]> | null)
  return {
    songs: {
      id: songs.map((s, i) => s.id ?? i + 1),
      title: songs.map((s, i) => (s.title === undefined ? `Song ${i + 1}` : s.title)),
      artist: column("artist"),
      album: column("album"),
      album_artist: column("album_artist"),
      year: column("year"),
      genre: column("genre"),
      duration: column("duration"),
      art: column("art"),
      artwork_url: column("artwork_url"),
      source: songs.map(() => "local_scan"),
      color: column("color"),
      disc: column("disc"),
      track: column("track"),
      tags: songs.map((s) => s.tags ?? []),
      playlists: songs.map((s) => s.playlists ?? []),
    },
    tags: tags.map((name, i) => ({ id: i + 1, name })),
    playlists: playlists.map((name, i) => ({ id: i + 1, name })),
  }
}

/** A repeatable random number in 0..1. */
export function random(seed: number): () => number {
  let r = seed
  return () => (r = (r * 16807) % 2147483647) / 2147483647
}

export function generated(count: number, seed = 11): LibraryIndexData {
  const next = random(seed)
  const pick = (n: number) => Math.floor(next() * n)
  const genres = ["Rock", "Pop", "Jazz", "Synthpop", "Ambient", "Folk", "Hip-Hop", "Classical", "Metal", "Soul"]
  const songs: Song[] = Array.from({ length: count }, (_, i) => {
    const artist = pick(Math.max(1, count / 25))
    const album = pick(3)
    return {
      title: `Track ${i} ${["night", "rain", "café", "river"][pick(4)]}`,
      artist: next() < 0.02 ? null : `Artist ${artist}`,
      album: next() < 0.05 ? null : `Album ${artist}-${album}`,
      year: next() < 0.1 ? null : 1960 + pick(65),
      genre: next() < 0.1 ? null : next() < 0.2 ? `${genres[pick(10)]}; ${genres[pick(10)]}` : genres[pick(10)],
      duration: next() < 0.02 ? null : 90 + pick(360),
      art: `${artist}-${album}.jpg`,
      color: `oklch(0.${50 + album} 0.2000 ${(artist * 37) % 360}.0)`,
      tags: next() < 0.3 ? [1 + pick(8)] : [],
      playlists: next() < 0.2 ? [1 + pick(5)] : [],
    }
  })
  const named = (word: string, n: number) => Array.from({ length: n }, (_, i) => `${word} ${i + 1}`)
  return library(songs, named("tag", 8), named("list", 5))
}
