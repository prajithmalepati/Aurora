/* Songs that are not in the library, like those that were played most lately. Asked of YouTube when somebody wants them. */
import { ApiError } from "@/lib/api"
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

/** Tells of each group as it comes, and at the end how many there were; fails when nobody answers. */
export async function newToYou(source: string, tell: (idea: Idea) => void, now = Math.floor(Date.now() / 1000)): Promise<"unplayed" | number> {
  const { most, some } = await liked(now)
  if (!some.length) return "unplayed"
  const told = new Set(most.map(nameOf))
  const answers = await Promise.allSettled(
    some.map(async (like) => {
      // a song it does not have is an answer too
      const similar = await similarTo(source, like).catch((e: unknown) => {
        if (e instanceof ApiError && e.status === 404) return []
        throw e
      })
      const found = similar.filter((song) => isGuest(song) && !told.has(nameOf(song)) && told.add(nameOf(song)))
      if (found.length) tell({ like, songs: found.slice(0, FROM_EACH) })
      return found.length > 0
    }),
  )
  if (answers.every((one) => one.status === "rejected")) throw new Error("Nobody answered")
  return answers.filter((one) => one.status === "fulfilled" && one.value).length
}
