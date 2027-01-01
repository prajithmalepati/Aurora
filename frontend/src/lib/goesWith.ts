/* Songs that go well with others. Those of the library, and why: found on this device, from lists, listening, artists,
   tags and genres. And others that YouTube knows. */
import { api } from "@/lib/api"
import { playlistSongToSong } from "@/lib/playlistQueue"
import { shuffled } from "@/lib/shuffled"
import { nameOf } from "@/lib/songName"
import { similarTo } from "@/stores/youtubeStore"
import type { ApiResponse, PlaylistSong, Song } from "@/types"

type Why =
  | { kind: "list" | "next" | "tag" | "genre" | "album"; name: string }
  | { kind: "artist"; name: string; count: number }

export interface Fitting {
  song: Song
  why?: Why
}

interface Ask {
  /** what is there already and must not come */
  not?: number[]
  /** the playlist whose songs these are */
  playlist?: number
  limit?: number
}

export async function goesWith(ids: number[], ask: Ask = {}): Promise<Fitting[]> {
  return (await api.post<ApiResponse<Fitting[]>>("/songs/goes-with", { ids, ...ask })).data
}

/** So many songs of a playlist are asked about, one question each. */
const ASKED = 3

/** In turns what goes with each of some songs of a playlist, and nothing that is in it under another name. */
export async function goesWithOnYouTube(source: string, songs: PlaylistSong[]): Promise<Fitting[]> {
  const some = shuffled(songs).slice(0, ASKED)
  const answers = await Promise.allSettled(some.map((song) => similarTo(source, playlistSongToSong(song))))
  const found = answers.flatMap((one) => (one.status === "fulfilled" ? [one.value] : []))
  if (!found.length) throw new Error("Nothing answered")
  const known = new Set(songs.map(nameOf))
  const turns = Array.from({ length: Math.max(...found.map((list) => list.length)) }, (_, i) => found.flatMap((list) => list[i] ?? []))
  return turns.flat().filter((song) => !known.has(nameOf(song)) && known.add(nameOf(song))).map((song) => ({ song }))
}

export function whyWords(why: Why): string {
  switch (why.kind) {
    case "list":
      return `Also in ${why.name}`
    case "next":
      return `Heard together with ${why.name}`
    case "artist":
      return why.count === 1 ? `Also by ${why.name}` : `${why.count} others here by ${why.name}`
    case "tag":
      return `Also tagged ${why.name}`
    case "genre":
      return `Same genre: ${why.name}`
    case "album":
      return `Also on ${why.name}`
  }
}
