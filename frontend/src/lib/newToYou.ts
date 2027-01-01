/* Songs that are not in the library, like those that were played most lately. Asked of YouTube when somebody wants them. */
import { lookBack } from "@/lib/lookingBack"
import { isGuest } from "@/lib/guestSongs"
import { shuffled } from "@/lib/shuffled"
import { nameOf } from "@/lib/songName"
import { similarTo } from "@/stores/youtubeStore"
import type { Song } from "@/types"

export interface Idea {
  /** the song they are like */
  like: Song
  songs: Song[]
}

const LATELY_S = 90 * 86_400
/** One question each. */
const LIKED = 4
const OUT_OF = 16
const FROM_EACH = 6

/** The most played songs of the last three months, or of all time where that is not enough; no artist twice. */
async function liked(now: number): Promise<{ most: Song[]; some: Song[] }> {
  const read = async (from: number) => (await lookBack({ from, to: now + 1, step: "year" })).top_songs.map((one) => one.song)
  const lately = await read(now - LATELY_S)
  const most = lately.length >= LIKED ? lately : await read(0)
  const artists = new Set<string | null>()
  const some = shuffled(most.slice(0, OUT_OF)).filter((song) => !artists.has(song.artist) && artists.add(song.artist)).slice(0, LIKED)
  return { most, some }
}

/** Tells of each group as it comes. False when nothing was played yet; fails when nobody answers. */
export async function newToYou(source: string, tell: (idea: Idea) => void, now = Math.floor(Date.now() / 1000)): Promise<boolean> {
  const { most, some } = await liked(now)
  const told = new Set(most.map(nameOf))
  const answers = await Promise.allSettled(
    some.map(async (like) => {
      const found = (await similarTo(source, like)).filter((song) => isGuest(song) && !told.has(nameOf(song)) && told.add(nameOf(song)))
      if (found.length) tell({ like, songs: found.slice(0, FROM_EACH) })
    }),
  )
  if (some.length && answers.every((one) => one.status === "rejected")) throw new Error("Nobody answered")
  return some.length > 0
}
