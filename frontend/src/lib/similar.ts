/* Songs that go well after one: from YouTube, so that its queue does not end, or else from the library. */
import { goesWith } from "@/lib/goesWith"
import { isGuest } from "@/lib/guestSongs"
import { nameOf } from "@/lib/songName"
import { comesWithAurora } from "@/lib/songSource"
import { toast } from "@/lib/toast"
import { newLoad } from "@/mix/play"
import { isPlayable, isPreviewing, usePlayerStore } from "@/stores/playerStore"
import { useSettingsStore } from "@/stores/settingsStore"
import { readySource, similarTo } from "@/stores/youtubeStore"
import type { Song } from "@/types"

/** A song that is only passed through is not asked about. */
const SETTLES_MS = 1000
/** How far from its end a queue is still one of YouTube: similar songs the library has as files stand among them. */
const NEAR_END = 10

const player = () => usePlayerStore.getState()
/** This queue at this length. */
const markOf = ({ queueSeq, queue }: { queueSeq: number; queue: Song[] }) => `${queueSeq}:${queue.length}`
/** What was asked for it, once: whoever asks again waits for the same answer. */
let asked: { mark: string; answer: Promise<boolean> } | null = null

/** Those of `songs` whose names were not heard and do not come. */
function fresh(songs: Song[]): Song[] {
  const { queue, queueHistory } = player()
  const known = new Set([...queue, ...queueHistory].map(nameOf))
  return songs.filter((song) => isPlayable(song) && !known.has(nameOf(song)) && known.add(nameOf(song)))
}

/** Puts songs similar to `song` behind the queue that is there now, and says whether there are any. */
function bringSimilar(song: Song): Promise<boolean> {
  const sourceId = readySource()
  if (!sourceId) return Promise.resolve(false)
  const mark = markOf(player())
  if (asked?.mark !== mark) asked = { mark, answer: bring(sourceId, song) }
  return asked.answer
}

async function bring(sourceId: string, song: Song): Promise<boolean> {
  const { queueSeq } = player()
  const found = await similarTo(sourceId, song)
  // another queue has come, which these do not belong to
  if (player().queueSeq !== queueSeq) return true
  const songs = fresh(found)
  player().extendQueue([], songs)
  return songs.length > 0
}

/** The same for a queue of YouTube that is about to end. False for any other, and when none could be had. */
export async function goOnSimilar(queue: Song[]): Promise<boolean> {
  const last = queue.slice(-NEAR_END).findLast((song) => comesWithAurora(song.source))
  return !!last && bringSimilar(last).catch(() => false)
}

/** Plays a song that a search found: similar ones follow it, or failing that the `others` that were found. */
export async function playFound(song: Song, others: Song[], load = newLoad()): Promise<void> {
  load.play(song, [song])
  if (!useSettingsStore.getState().continuePlayback) return
  const { queueSeq } = player()
  if (!(await bringSimilar(song).catch(() => false)) && player().queueSeq === queueSeq) player().extendQueue([], fresh(others))
}

async function bringFitting(song: Song): Promise<boolean> {
  if (isGuest(song)) return false
  const { queueSeq } = player()
  const songs = fresh((await goesWith([song.id])).map((one) => one.song))
  if (player().queueSeq === queueSeq) player().extendQueue([], songs)
  return songs.length > 0
}

/** Plays `song`, or leaves it playing, with similar ones in place of the queue. */
export async function playSimilar(song: Song): Promise<void> {
  const { currentSong, isPlaying, onlyCurrent, togglePlay } = player()
  if (currentSong?.id !== song.id) newLoad().play(song, [song])
  else {
    onlyCurrent()
    if (!isPlaying) togglePlay()
  }
  const asked = readySource() !== null
  // without an answer from there the library has one
  if ((await bringSimilar(song).catch(() => false)) || (await bringFitting(song).catch(() => false))) toast.success(`Songs like "${song.title}" come next`)
  else toast.info(asked ? `There are no songs like "${song.title}"` : `Your library has no songs like "${song.title}"`)
}

/** While the app is there: similar songs join a queue of YouTube while its last song plays, so that none has to be waited for. */
export function followQueueEnd(): () => void {
  let waiting = ""
  let timer: ReturnType<typeof setTimeout> | undefined
  const look = () => {
    const now = player()
    const { isPlaying, repeatMode, queue, queueIndex, sleepTimer } = now
    const last = isPlaying && repeatMode === "none" && queue.length > 0 && queueIndex >= queue.length - 1
    const ends = last && sleepTimer?.mode !== "end-of-track" && !isPreviewing(now) && useSettingsStore.getState().continuePlayback
    const mark = ends ? markOf(now) : ""
    if (mark === waiting) return
    waiting = mark
    clearTimeout(timer)
    if (mark) timer = setTimeout(() => void goOnSimilar(player().queue), SETTLES_MS)
  }
  const stop = usePlayerStore.subscribe(look)
  return () => {
    clearTimeout(timer)
    stop()
  }
}
