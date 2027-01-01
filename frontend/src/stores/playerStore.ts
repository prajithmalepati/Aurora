import { canAsk, comesWithAurora, sourceOf } from "@/lib/songSource"
import { create } from "zustand"
import type { Song } from "@/types"
import { api } from "@/lib/api"
import { isGuest } from "@/lib/guestSongs"
import { readPlace, type PlayPlace } from "@/lib/playPlace"
import { placeBack, putBack } from "@/lib/putBack"
import { forget, store, stored } from "@/lib/storage"
import { toast } from "@/lib/toast"
import { useAddonStore } from "@/stores/addonStore"
import { usePlayed } from "@/stores/playedStore"
import { useSettingsStore } from "@/stores/settingsStore"

const MAX_HISTORY = 100

const QUEUE_SAVE_KEY = "aurora-queue-v1"

/** Server limit for POST /songs/by-ids. */
const RESTORE_BATCH = 5000

interface QueuePersistShape {
  queueIds: number[]
  originalQueueIds: number[]
  currentSongId: number
  currentIndex: number
  seek: number
  repeatMode: "none" | "all" | "one"
  shuffle: boolean
  queuePlaylistId: number | null
  queueByHand?: number[]
  queueFrom?: PlayPlace
  /** Start and end, in milliseconds, of the songs a playlist plays only a part of, by song id. */
  cuts?: Record<string, [number, number]>
}

function cutsOf(songs: Song[]): QueuePersistShape["cuts"] {
  const cut = songs.filter((s) => s.start_time_ms || s.end_time_ms)
  return cut.length ? Object.fromEntries(cut.map((s) => [s.id, [s.start_time_ms ?? 0, s.end_time_ms ?? 0]])) : undefined
}

/** `song` with its saved cut, unless that makes no sense: the saved data is untrusted. */
function withCut(song: Song, cuts: QueuePersistShape["cuts"]): Song {
  const cut = cuts?.[song.id] as unknown
  if (!Array.isArray(cut) || cut.length !== 2 || !cut.every((ms): ms is number => Number.isFinite(ms) && ms >= 0)) return song
  const [start_time_ms, end_time_ms] = cut
  return end_time_ms && end_time_ms <= start_time_ms ? song : { ...song, start_time_ms, end_time_ms }
}

/** Throttle: only save seek to localStorage every 5 seconds. */
let lastSeekSaveTime = 0
const SEEK_SAVE_INTERVAL_MS = 5000

/** Where the song stands, written while it plays in place of the whole queue. */
const PLACE_SAVE_KEY = "aurora-queue-place-v1"
/** What the last whole save held, or nothing when it failed. */
let kept: PlayerState | null = null
let toldFull = false

/** Whether all the whole save holds, but for the place in the song, is still as it was. */
const isKept = (s: PlayerState) =>
  kept !== null &&
  s.currentSong?.id === kept.currentSong?.id &&
  (["queue", "originalQueue", "queueIndex", "repeatMode", "isShuffled", "queuePlaylistId", "queueByHand", "queueFrom"] as const)
    .every((field) => s[field] === kept?.[field])

function savePlace(s: PlayerState, seek: number): void {
  // without room the whole save says so
  store(PLACE_SAVE_KEY, JSON.stringify({ songId: s.currentSong?.id, seek }))
}

/** The place written since the whole save, if it is of the same song. */
function savedPlace(songId: number): number | undefined {
  try {
    const place = JSON.parse(stored(PLACE_SAVE_KEY) ?? "null") as { songId?: number; seek?: number } | null
    return place?.songId === songId ? place.seek : undefined
  } catch {
    return undefined
  }
}

/** Write current queue state to localStorage. */
function saveQueueToStorage(get: () => PlayerState, seekOverride?: number): void {
  const s = get()
  if (!s.currentSong || s.queue.length === 0 || isPreviewing(s)) return
  const shape: QueuePersistShape = {
    queueIds: s.queue.map((song) => song.id),
    originalQueueIds: s.originalQueue.map((song) => song.id),
    currentSongId: s.currentSong.id,
    currentIndex: s.queueIndex,
    seek: seekOverride ?? s.seek,
    repeatMode: s.repeatMode,
    shuffle: s.isShuffled,
    queuePlaylistId: s.queuePlaylistId,
    queueByHand: s.queueByHand.length ? s.queueByHand : undefined,
    queueFrom: s.queueFrom ?? undefined,
    cuts: cutsOf(s.queue.concat(s.originalQueue)),
  }
  if (store(QUEUE_SAVE_KEY, JSON.stringify(shape))) {
    forget(PLACE_SAVE_KEY)
    kept = s
    toldFull = false
  } else {
    // an older queue must not come back in place of this one
    kept = null
    forget(QUEUE_SAVE_KEY)
    if (!toldFull) toast.error("This queue could not be saved for next time.")
    toldFull = true
  }
}

/** A song is playable if it has a local file or is streamed from an add-on or a server, and is not known to be gone. One
 *  from YouTube needs YouTube, unless it was kept. */
export function isPlayable(song: { id?: number; file_path?: string | null; source?: string; missing?: boolean }): boolean {
  if (song.missing) return false
  if (!comesWithAurora(song.source)) return !!song.file_path || sourceOf(song.source).kind !== "file"
  const { addons } = useAddonStore.getState()
  return canAsk(song.source, addons) || (usePlayed.getState().here.has(song.id ?? 0) && addons.some((a) => a.enabled && `addon:${a.id}` === song.source))
}

/** What `isPlayable` looks at besides the song, for those who show or keep its answer. */
export function useWhatPlays() {
  return [useAddonStore((s) => s.addons), usePlayed((s) => s.here)] as const
}

/** A trim is being tried: the queue is that song alone, until another one comes. */
export const isPreviewing = (s: Pick<PlayerState, "queueSeq" | "previewSeq">) => s.previewSeq === s.queueSeq

/** Songs play between their cuts: always while a trim is tried. */
export const cutsAreUsed = () => useSettingsStore.getState().respectTrims || isPreviewing(usePlayerStore.getState())

/** Where a song starts, in seconds: at its cut, where cuts are used. */
export function songStart(song: Song | null): number {
  return cutsAreUsed() ? (song?.start_time_ms ?? 0) / 1000 : 0
}

/** Repeat-one, or repeat-all over a single entry: the song follows itself, so
 *  `currentSong.id` never changes and the audio hook has to loop it. */
export function loopsCurrentSong(s: { repeatMode: "none" | "all" | "one"; queue: unknown[] }): boolean {
  return s.repeatMode === "one" || (s.repeatMode === "all" && s.queue.length === 1)
}

/** The song that plays once this one has ended; `null` when the queue ends with it. */
export function songAfter(s: Pick<PlayerState, "repeatMode" | "queue" | "queueIndex" | "currentSong">): Song | null {
  if (loopsCurrentSong(s) && s.currentSong) return s.currentSong
  return s.queue[s.queueIndex + 1] ?? (s.repeatMode === "all" ? s.queue[0] : null) ?? null
}

/** Where the song last played stands: the nearest copy before `from`, else the nearest after it, else -1. */
function nearestCopy(queue: Song[], id: number, from: number): number {
  for (let i = Math.min(from, queue.length) - 1; i >= 0; i--) if (queue[i].id === id) return i
  return queue.findIndex((s, i) => i >= from && s.id === id)
}

/** The current song's place in the restored `queue`, or that of the song after it when it is not among the `known` ones.
 *  The saved data is untrusted: its `currentIndex` counts only when it is a place that holds that song, or when no place
 *  does. */
function restoredIndex(data: QueuePersistShape, queue: Song[], known: Map<number, Song>): number {
  const id = data.currentSongId
  const saved = Number.isInteger(data.currentIndex) && data.currentIndex >= 0 ? data.currentIndex : 0
  // its place once the songs that cannot play are left out
  const at = data.queueIds.slice(0, saved).filter((i) => known.has(i)).length
  if (!known.has(id)) return Math.min(at, queue.length - 1)
  if (data.queueIds[saved] === id) return at
  const copy = nearestCopy(queue, id, at)
  return copy >= 0 ? copy : at
}

const removeOneById = (list: Song[], id: number) => {
  const i = list.findIndex((s) => s.id === id)
  return i === -1 ? list : [...list.slice(0, i), ...list.slice(i + 1)]
}

/** What Undo needs of a queue that is about to go. */
type KeptQueue = Pick<PlayerState, "queue" | "originalQueue" | "queueIndex" | "isShuffled" | "queuePlaylistId" | "queueByHand" | "queueFrom" | "currentSong">

export const keptQueue = ({ queue, originalQueue, queueIndex, isShuffled, queuePlaylistId, queueByHand, queueFrom, currentSong }: PlayerState): KeptQueue =>
  ({ queue, originalQueue, queueIndex, isShuffled, queuePlaylistId, queueByHand, queueFrom, currentSong })

/** Somebody took trouble over it, so throwing it away can be undone. */
const hasHandPicked = ({ queue, queueByHand }: KeptQueue) => queue.some((s) => queueByHand.includes(s.id))

const insertAt = (list: Song[], at: number, song: Song) => [...list.slice(0, at), song, ...list.slice(at)]

/** Where a song heard before plays from: its nearest copy or, where the queue has none, a new place in front of the song
 *  that plays now, which is then the next one again. */
function placeOfHeard({ queue, originalQueue, queueIndex, isShuffled }: Pick<PlayerState, "queue" | "originalQueue" | "queueIndex" | "isShuffled">, song: Song) {
  const at = nearestCopy(queue, song.id, queueIndex)
  if (at >= 0) return { queue, originalQueue, queueIndex: at }
  const before = originalQueue.findIndex((s) => s.id === queue[queueIndex]?.id)
  return {
    queue: insertAt(queue, queueIndex, song),
    originalQueue: isShuffled ? insertAt(originalQueue, Math.max(before, 0), song) : originalQueue,
    queueIndex,
  }
}

/** The kept queue again, with the song that plays now left playing: where it is not the one that stood at the kept
 *  place, it goes in right after that one. */
function queueAsKept(kept: KeptQueue, playing: Song | null) {
  let { queue, originalQueue, queueIndex } = kept
  if (playing && queue[queueIndex]?.id !== playing.id) {
    if (queue[queueIndex + 1]?.id !== playing.id) {
      const before = originalQueue.findIndex((s) => s.id === queue[queueIndex]?.id)
      if (kept.isShuffled) originalQueue = insertAt(originalQueue, before + 1, playing)
      queue = insertAt(queue, queueIndex + 1, playing)
    }
    queueIndex += 1
  }
  return { ...kept, queue, originalQueue, queueIndex, currentSong: playing ?? kept.currentSong }
}

/** Put a queue that was thrown away back; the song that plays is not touched. */
function bringBack(kept: KeptQueue): void {
  const { currentSong, queueSeq } = usePlayerStore.getState()
  usePlayerStore.setState({
    ...queueAsKept(kept, currentSong),
    queueSeq: queueSeq + 1,
    ...(currentSong ? {} : { isPlaying: false, seek: 0, duration: kept.currentSong?.duration ?? 0 }),
  })
  saveQueueToStorage(usePlayerStore.getState)
}

/** Songs added while nothing is chosen: the first one waits, paused, and the player can be used. */
function chooseFirst(): void {
  const { currentSong, queue } = usePlayerStore.getState()
  if (currentSong) return
  usePlayerStore.setState({ currentSong: queue[0], queueIndex: 0, isPlaying: false, seek: 0, duration: queue[0].duration ?? 0 })
}

/** The queue of the last time, while it is on its way. Songs added meanwhile wait for it, or they would take its place. */
let comingBack: Promise<void> | null = null
const waitForQueue = () => (usePlayerStore.getState().currentSong ? null : comingBack)

/** The audio hook starts a song when `currentSong.id` changes. A queue can hold
 *  one song in neighbouring places, so those starts are counted separately. A
 *  one-song queue is left to `loopsCurrentSong`. */
const songStartsAfter = (
  s: { songStarts: number; currentSong: Song | null; queue: Song[] },
  nextSong: Song,
) => (s.queue.length > 1 && s.currentSong?.id === nextSong.id ? s.songStarts + 1 : s.songStarts)

type SleepTimer =
  | { mode: "minutes"; endsAt: number }
  | { mode: "end-of-track" }
  | null

let sleepTimeout: ReturnType<typeof setTimeout> | null = null

interface PlayerState {
  sleepTimer: SleepTimer
  currentSong: Song | null
  /** Raised when the queue moves from a song to the same song. */
  songStarts: number
  /** The song of the last time, until its engine has been told where it was. */
  broughtBack: number | null
  /** Raised when the queue is replaced or emptied: songs still on their way belong to the old one. */
  queueSeq: number
  /** The `queueSeq` of the queue a trim is tried in. */
  previewSeq: number | null
  /** Add songs around the queue without disturbing what plays. */
  extendQueue: (before: Song[], after: Song[]) => void
  queue: Song[]
  queueIndex: number
  queueHistory: Song[]
  isPlaying: boolean
  volume: number          // 0 to 1
  preMuteVolume: number   // volume to restore when unmuting
  seek: number            // current position in seconds
  duration: number        // total duration in seconds
  repeatMode: "none" | "all" | "one"
  isShuffled: boolean
  originalQueue: Song[]
  queuePlaylistId: number | null
  /** Ids of the songs put into the queue, or moved in it, by hand. */
  queueByHand: number[]
  /** The list the queue was started from, where the playlist id does not say it. */
  queueFrom: PlayPlace | null
  isBuffering: boolean
  isCrossfading: boolean
  /** the next song is current, but silent until the old one is halfway out */
  joinsLater: boolean
  crossfadeFromTitle: string | null
  setIsBuffering: (v: boolean) => void
  setCrossfading: (crossfading: boolean, fromTitle?: string, joinsLater?: boolean) => void

  /** `at` says which copy of `song` was pressed, as a place in `queue`. */
  playSong: (song: Song, queue?: Song[], playlistId?: number | null, at?: number, from?: PlayPlace) => void
  /** Take all others out of the queue; the song that plays goes on. */
  onlyCurrent: () => void
  togglePlay: () => void
  next: () => void
  /** Manual Next: advances even while the end-of-track sleep timer is armed. */
  skip: () => void
  setSleepTimer: (timer: SleepTimer) => void
  clearSleepTimer: () => void
  previous: () => void
  /** Play another song of the queue, leaving the queue and shuffle as they are. */
  jumpTo: (index: number) => void
  /** Play a song of the queue's history again, leaving the queue and shuffle as they are. */
  playHeard: (song: Song) => void
  setVolume: (v: number) => void
  toggleMute: () => void
  setSeek: (s: number) => void
  setDuration: (d: number) => void
  updateSeek: (s: number) => void
  stop: () => void
  cycleRepeat: () => void
  toggleShuffle: () => void
  playNext: (songs: Song | Song[]) => void
  addToQueue: (songs: Song | Song[]) => void
  reorderQueue: (fromIndex: number, toIndex: number) => void
  /** `quiet` where the app takes the song out, so there is nothing to undo. */
  removeFromQueue: (index: number, options?: { quiet?: boolean }) => void
  /** Take songs that are no longer in the library out of the queue and its history. */
  forget: (gone: (song: Song) => boolean) => void
  /** The new cut of a song of a playlist, where the queue is that playlist. */
  setCut: (playlistId: number, songId: number, startMs: number, endMs: number) => void
  clearQueue: () => void
  restoreQueue: (allSongs: Song[], saved?: QueuePersistShape) => void
  restoreQueueFromServer: () => Promise<void>
}

function loadStoredVolume(): number {
  const saved = parseFloat(stored("aurora-volume") ?? "")
  return !isNaN(saved) && saved >= 0 && saved <= 1 ? saved : 0.7
}

const _initVol = loadStoredVolume()

export function shuffleArray<T>(arr: T[]): T[] {
  const a = [...arr]
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[a[i], a[j]] = [a[j], a[i]]
  }
  return a
}

export const usePlayerStore = create<PlayerState>((set, get) => ({
  currentSong: null,
  songStarts: 0,
  broughtBack: null,
  queueSeq: 0,
  previewSeq: null,
  sleepTimer: null,
  queue: [],
  queueIndex: 0,
  queueHistory: [],
  isPlaying: false,
  volume: _initVol,
  preMuteVolume: _initVol > 0 ? _initVol : 0.7,
  seek: 0,
  duration: 0,
  repeatMode: "none",
  isShuffled: false,
  originalQueue: [],
  queuePlaylistId: null,
  queueByHand: [],
  queueFrom: null,
  isBuffering: false,
  isCrossfading: false,
  joinsLater: false,
  crossfadeFromTitle: null,

  playSong: (song, queue, playlistId = null, at, from) => {
    if (!isPlayable(song)) return
    const newQueue = queue?.filter(isPlayable) ?? [song]
    const pressed = at !== undefined && queue?.[at]?.id === song.id ? at : undefined
    const index = pressed === undefined
      ? newQueue.findIndex((s) => s.id === song.id)
      // its place once the songs that cannot play are left out
      : (queue as Song[]).slice(0, pressed).filter(isPlayable).length
    const prev = get().currentSong
    const prevHistory = get().queueHistory
    const history = prev && prev.id !== song.id
      ? [...prevHistory, prev].slice(-MAX_HISTORY)
      : prevHistory
    const old = keptQueue(get())
    const sameQueue = newQueue.length === old.queue.length && newQueue.every((s, i) => s.id === old.queue[i].id)
    const thrownAway = !sameQueue && hasHandPicked(old)
    set({
      queueSeq: get().queueSeq + 1,
      queueByHand: sameQueue ? old.queueByHand : [],
      // the queue panel plays the same queue again and does not know where it came from
      queueFrom: from ?? (sameQueue && playlistId === null ? old.queueFrom : null),
      currentSong: song,
      songStarts: pressed === undefined ? get().songStarts : songStartsAfter({ ...get(), queue: newQueue }, song),
      queue: newQueue,
      queueIndex: index >= 0 ? index : 0,
      queueHistory: history,
      isPlaying: true,
      seek: 0,
      duration: song.duration ?? 0,
      isShuffled: false,
      originalQueue: [],
      queuePlaylistId: playlistId ?? null,
    })
    saveQueueToStorage(get)
    if (thrownAway) toast.undo("Queue replaced", () => bringBack(old))
  },

  onlyCurrent: () => {
    const { currentSong } = get()
    if (!currentSong) return
    const old = keptQueue(get())
    set({
      queueSeq: get().queueSeq + 1,
      queue: [currentSong],
      queueIndex: 0,
      isShuffled: false,
      originalQueue: [],
      queuePlaylistId: null,
      queueByHand: [],
      queueFrom: null,
    })
    saveQueueToStorage(get)
    if (hasHandPicked(old)) toast.undo("Queue replaced", () => bringBack(old))
  },

  togglePlay: () => {
    const { currentSong, isPlaying } = get()
    if (!currentSong) return
    set({ isPlaying: !isPlaying })
    // Save on pause so seek is persisted
    if (isPlaying) {
      saveQueueToStorage(get)
    }
  },

  setSleepTimer: (timer) => {
    if (sleepTimeout) clearTimeout(sleepTimeout)
    sleepTimeout = null
    if (timer?.mode === "minutes") {
      sleepTimeout = setTimeout(() => {
        sleepTimeout = null
        set({ isPlaying: false, sleepTimer: null })
        saveQueueToStorage(get)
      }, Math.max(0, timer.endsAt - Date.now()))
    }
    set({ sleepTimer: timer })
  },

  clearSleepTimer: () => get().setSleepTimer(null),

  skip: () => {
    const timer = get().sleepTimer
    if (timer?.mode !== "end-of-track") {
      get().next()
      return
    }
    set({ sleepTimer: null })
    get().next()
    set({ sleepTimer: timer })
  },

  next: () => {
    const { queue, queueIndex, repeatMode, currentSong, queueHistory, sleepTimer } = get()
    // The audio hook calls next() at natural end of track: stop there instead
    if (sleepTimer?.mode === "end-of-track" && !isPreviewing(get())) {
      set({ isPlaying: false, sleepTimer: null })
      saveQueueToStorage(get)
      return
    }
    if (queue.length === 0) return
    // repeat-one is handled by useAudioPlayer onend — pressing Next still advances
    if (queueIndex < queue.length - 1) {
      const nextSong = queue[queueIndex + 1]
      const history = currentSong
        ? [...queueHistory, currentSong].slice(-MAX_HISTORY)
        : queueHistory
      set({
        currentSong: nextSong,
        songStarts: songStartsAfter(get(), nextSong),
        queueIndex: queueIndex + 1,
        queueHistory: history,
        isPlaying: true,
        seek: 0,
        duration: nextSong.duration ?? 0,
      })
      saveQueueToStorage(get)
    } else if (repeatMode === "all") {
      const firstSong = queue[0]
      const history = currentSong
        ? [...queueHistory, currentSong].slice(-MAX_HISTORY)
        : queueHistory
      set({
        currentSong: firstSong,
        songStarts: songStartsAfter(get(), firstSong),
        queueIndex: 0,
        queueHistory: history,
        isPlaying: true,
        seek: 0,
        duration: firstSong.duration ?? 0,
      })
      saveQueueToStorage(get)
    } else {
      // end of queue, no repeat — stop but keep currentSong visible
      set({ isPlaying: false })
    }
  },

  jumpTo: (index) => {
    const { queue, currentSong, queueHistory } = get()
    const song = queue[index]
    if (!song) return
    const history = currentSong && currentSong.id !== song.id
      ? [...queueHistory, currentSong].slice(-MAX_HISTORY)
      : queueHistory
    set({
      currentSong: song,
      songStarts: songStartsAfter(get(), song),
      queueIndex: index,
      queueHistory: history,
      isPlaying: true,
      seek: 0,
      duration: song.duration ?? 0,
    })
    saveQueueToStorage(get)
  },

  playHeard: (song) => {
    const { queueIndex, ...lists } = placeOfHeard(get(), song)
    set(lists)
    get().jumpTo(queueIndex)
  },

  previous: () => {
    const { queue, queueIndex, seek, queueHistory, currentSong } = get()
    const start = songStart(currentSong)
    if (seek - start > 3) {
      set({ seek: start })
      saveQueueToStorage(get)
      return
    }
    // Try history first — pop the last played song
    if (queueHistory.length > 0) {
      const historySong = queueHistory[queueHistory.length - 1]
      set({
        currentSong: historySong,
        songStarts: songStartsAfter(get(), historySong),
        ...placeOfHeard(get(), historySong),
        queueHistory: queueHistory.slice(0, -1),
        isPlaying: true,
        seek: 0,
        duration: historySong.duration ?? 0,
      })
      saveQueueToStorage(get)
      return
    }
    if (queueIndex > 0) {
      const prevSong = queue[queueIndex - 1]
      set({
        currentSong: prevSong,
        songStarts: songStartsAfter(get(), prevSong),
        queueIndex: queueIndex - 1,
        isPlaying: true,
        seek: 0,
        duration: prevSong.duration ?? 0,
      })
      saveQueueToStorage(get)
    } else {
      // at queue start with seek <= 3s — restart current song
      set({ seek: start })
    }
  },

  setVolume: (v) => {
    const clamped = Math.max(0, Math.min(1, v))
    if (clamped > 0) {
      set({ volume: clamped, preMuteVolume: clamped })
    } else {
      set({ volume: clamped })
    }
    store("aurora-volume", String(clamped))
  },

  toggleMute: () => {
    const { volume, preMuteVolume } = get()
    if (volume > 0) {
      set({ volume: 0, preMuteVolume: volume })
      store("aurora-volume", "0")
    } else {
      const restored = preMuteVolume > 0 ? preMuteVolume : 0.7
      set({ volume: restored })
      store("aurora-volume", String(restored))
    }
  },
  setSeek: (s) => set({ seek: s }),
  setDuration: (d) => set({ duration: d }),
  updateSeek: (s) => {
    set({ seek: s })
    // Throttled seek save — at most every 5 seconds
    const now = Date.now()
    if (now - lastSeekSaveTime >= SEEK_SAVE_INTERVAL_MS) {
      lastSeekSaveTime = now
      if (isKept(get())) savePlace(get(), s)
      else saveQueueToStorage(get, s)
    }
  },

  extendQueue: (before, after) => {
    if (!before.length && !after.length) return
    const { queue, queueIndex, isShuffled, originalQueue } = get()
    if (isShuffled) {
      set({
        queue: queue.concat(shuffleArray(before.concat(after))),
        originalQueue: before.concat(originalQueue, after),
      })
    } else {
      set({ queue: before.concat(queue, after), queueIndex: queueIndex + before.length })
    }
    saveQueueToStorage(get)
  },

  stop: () => {
    set({
      queueSeq: get().queueSeq + 1,
      currentSong: null,
      isPlaying: false,
      seek: 0,
      duration: 0,
      queue: [],
      queueIndex: 0,
      queueHistory: [],
      isShuffled: false,
      originalQueue: [],
      queuePlaylistId: null,
      queueByHand: [],
      queueFrom: null,
    })
    // Clear persisted queue on stop
    kept = null
    forget(QUEUE_SAVE_KEY)
  },

  setIsBuffering: (v) => set({ isBuffering: v }),

  setCrossfading: (crossfading, fromTitle, joinsLater = false) => set({
    isCrossfading: crossfading,
    joinsLater: crossfading && joinsLater,
    crossfadeFromTitle: crossfading ? (fromTitle ?? null) : null,
  }),

  cycleRepeat: () => {
    const { repeatMode } = get()
    const nextMode: Record<string, "none" | "all" | "one"> = {
      none: "all",
      all: "one",
      one: "none",
    }
    set({ repeatMode: nextMode[repeatMode] })
    saveQueueToStorage(get)
  },

  toggleShuffle: () => {
    const { isShuffled, queue, queueIndex, currentSong, originalQueue } = get()
    if (queue.length === 0) return
    if (!isShuffled) {
      // the song that plays is the first, so that all others are still to come
      const plays = queue[queueIndex]?.id === currentSong?.id ? queueIndex : -1
      set({
        isShuffled: true,
        originalQueue: queue,
        queue: [...queue.slice(plays, plays + 1), ...shuffleArray(queue.filter((_, i) => i !== plays))],
        queueIndex: 0,
      })
    } else {
      const restored = originalQueue
      const newIndex = restored.findIndex((s) => s.id === currentSong?.id)
      set({
        isShuffled: false,
        queue: restored,
        queueIndex: newIndex >= 0 ? newIndex : 0,
        originalQueue: [],
      })
    }
    saveQueueToStorage(get)
  },

  playNext: (songs) => {
    const added = [songs].flat().filter(isPlayable)
    if (added.length === 0) return
    const wait = waitForQueue()
    if (wait) return void wait.then(() => get().playNext(added))
    const { queue, queueIndex, isShuffled, originalQueue, currentSong } = get()
    set({ queueByHand: get().queueByHand.concat(added.map((s) => s.id)) })
    // Insert after current song
    const newQueue = [...queue]
    newQueue.splice(queueIndex + 1, 0, ...added)
    // If shuffled, also update originalQueue so toggling off preserves the insert
    if (isShuffled && originalQueue.length > 0) {
      const newOrig = [...originalQueue]
      newOrig.splice(originalQueue.findIndex((s) => s.id === currentSong?.id) + 1, 0, ...added)
      set({ queue: newQueue, originalQueue: newOrig })
    } else {
      set({ queue: newQueue })
    }
    chooseFirst()
    saveQueueToStorage(get)
  },

  addToQueue: (songs) => {
    const added = [songs].flat().filter(isPlayable)
    if (added.length === 0) return
    const wait = waitForQueue()
    if (wait) return void wait.then(() => get().addToQueue(added))
    const { isShuffled, originalQueue } = get()
    set({ queue: get().queue.concat(added), queueByHand: get().queueByHand.concat(added.map((s) => s.id)) })
    if (isShuffled && originalQueue.length > 0) {
      set({ originalQueue: originalQueue.concat(added) })
    }
    chooseFirst()
    saveQueueToStorage(get)
  },

  reorderQueue: (fromIndex, toIndex) => {
    const { queue, queueIndex } = get()
    if (fromIndex < 0 || fromIndex >= queue.length) return
    if (toIndex < 0 || toIndex >= queue.length) return
    if (fromIndex === toIndex) return
    const newQueue = [...queue]
    const [moved] = newQueue.splice(fromIndex, 1)
    newQueue.splice(toIndex, 0, moved)
    // Adjust queueIndex if the current song was moved
    let newIndex = queueIndex
    if (fromIndex === queueIndex) {
      newIndex = toIndex
    } else if (fromIndex < queueIndex && toIndex >= queueIndex) {
      newIndex = queueIndex - 1
    } else if (fromIndex > queueIndex && toIndex <= queueIndex) {
      newIndex = queueIndex + 1
    }
    set({ queue: newQueue, queueIndex: newIndex, queueByHand: [...get().queueByHand, moved.id] })
    saveQueueToStorage(get)
  },

  removeFromQueue: (index, { quiet = false } = {}) => {
    const { queue, queueIndex, currentSong, isShuffled, originalQueue } = get()
    if (index < 0 || index >= queue.length) return
    if (index === queueIndex && currentSong) {
      // Removing current song — advance to next or stop
      const newQueue = queue.filter((_, i) => i !== index)
      if (newQueue.length === 0) {
        get().stop()
        return
      }
      const newIndex = Math.min(index, newQueue.length - 1)
      const nextSong = newQueue[newIndex]
      const newOrig = isShuffled ? removeOneById(originalQueue, currentSong.id) : []
      set({
        queue: newQueue,
        queueIndex: newIndex,
        currentSong: nextSong,
        songStarts: songStartsAfter(get(), nextSong),
        seek: 0,
        duration: nextSong.duration ?? 0,
        originalQueue: newOrig,
      })
      saveQueueToStorage(get)
    } else {
      const newQueue = queue.filter((_, i) => i !== index)
      const newIndex = index < queueIndex ? queueIndex - 1 : queueIndex
      const removed = queue[index]
      const newOrig = isShuffled ? removeOneById(originalQueue, removed.id) : originalQueue
      set({ queue: newQueue, queueIndex: newIndex, originalQueue: newOrig })
      saveQueueToStorage(get)
      if (quiet) return
      const { queueSeq } = get()
      toast.undo("Removed from the queue", () => {
        const now = get()
        // another queue has come since: the song was not taken from that one
        if (now.queueSeq !== queueSeq) return
        const at = isShuffled ? originalQueue.findIndex((s) => s.id === removed.id) : -1
        // shuffle may have been switched since: the list's own order is then in the other of the two
        const listed: [Song[], number] = at >= 0 ? [originalQueue, at] : [queue, index]
        const seen: [Song[], number] = now.isShuffled ? [queue, index] : listed
        const place = placeBack(now.queue, ...seen)
        set({
          queue: putBack(now.queue, ...seen),
          queueIndex: place <= now.queueIndex ? now.queueIndex + 1 : now.queueIndex,
          originalQueue: now.isShuffled ? putBack(now.originalQueue, ...listed) : now.originalQueue,
        })
        saveQueueToStorage(get)
      })
    }
  },

  forget: (gone) => {
    const { queue, queueIndex, queueHistory, currentSong, isShuffled, originalQueue } = get()
    const stays = (song: Song) => !gone(song)
    const kept = queue.filter(stays)
    const history = queueHistory.filter(stays)
    if (kept.length === queue.length && history.length === queueHistory.length) return
    if (kept.length === 0) return get().stop()
    const old = originalQueue.filter(stays)
    const before = queue.slice(0, queueIndex).filter(stays).length
    const at = Math.min(before, kept.length - 1)
    set({
      queue: kept,
      queueIndex: at,
      queueHistory: history,
      originalQueue: old,
      isShuffled: isShuffled && old.length > 0,
      ...(currentSong && gone(currentSong) ? { currentSong: kept[at], seek: 0, duration: kept[at].duration ?? 0 } : {}),
    })
    saveQueueToStorage(get)
  },

  setCut: (playlistId, songId, startMs, endMs) => {
    if (get().queuePlaylistId !== playlistId) return
    const cut = (song: Song) => (song.id === songId ? { ...song, start_time_ms: startMs, end_time_ms: endMs } : song)
    set((s) => ({
      currentSong: s.currentSong && cut(s.currentSong),
      queue: s.queue.map(cut),
      originalQueue: s.originalQueue.map(cut),
    }))
    saveQueueToStorage(get)
  },

  clearQueue: () => {
    const old = keptQueue(get())
    set({ queueSeq: get().queueSeq + 1 })
    const current = get().currentSong
    if (current) {
      set({ queue: [current], queueIndex: 0, queueByHand: [], isShuffled: false, originalQueue: [] })
      saveQueueToStorage(get)
      if (old.queue.length > 1) toast.undo("Queue cleared", () => bringBack(old))
    } else {
      get().stop()
    }
  },

  restoreQueueFromServer: () => {
    const bring = async () => {
      const raw = stored(QUEUE_SAVE_KEY)
      if (!raw) return
      let data: Partial<QueuePersistShape> | null
      try {
        data = JSON.parse(raw) as typeof data
      } catch {
        return
      }
      if (!data || !Array.isArray(data.queueIds) || !Array.isArray(data.originalQueueIds)) return
      const ids = [...new Set([data.currentSongId, ...data.queueIds, ...data.originalQueueIds])]
        // what its source lends is for one run of the app
        .filter((id): id is number => typeof id === "number" && !isGuest({ id }))
      if (ids.length === 0) return
      try {
        const songs: Song[] = []
        for (let start = 0; start < ids.length; start += RESTORE_BATCH) {
          const res = await api.post<{ data: Song[] }>("/songs/by-ids", { ids: ids.slice(start, start + RESTORE_BATCH) })
          // Something started (or the saved data changed) while the request was in flight.
          if (get().currentSong !== null) return
          if (stored(QUEUE_SAVE_KEY) !== raw) return
          for (const song of res.data) songs.push(song)
        }
        get().restoreQueue(songs, data as QueuePersistShape)
      } catch (e: unknown) {
        console.error("Queue restore failed:", e)
      }
    }
    comingBack ??= bring().finally(() => { comingBack = null })
    return comingBack
  },

  restoreQueue: (allSongs: Song[], saved?: QueuePersistShape) => {
    let data: QueuePersistShape
    if (saved) {
      data = saved
    } else {
      const raw = stored(QUEUE_SAVE_KEY)
      if (!raw) return
      try {
        data = JSON.parse(raw) as QueuePersistShape
      } catch {
        return
      }
    }
    // Guard against malformed shape (valid JSON, wrong keys)
    if (!data || !Array.isArray(data.queueIds) || !Array.isArray(data.originalQueueIds)) {
      return
    }
    // Build ID → Song lookup
    const songMap = new Map(allSongs.filter(isPlayable).map((s) => [s.id, withCut(s, data.cuts)]))

    // Map queue IDs, silently drop those that are gone
    const queue = data.queueIds
      .map((id) => songMap.get(id))
      .filter((s): s is Song => s !== undefined)

    if (queue.length === 0) return

    // Map originalQueue IDs (for shuffle state)
    const originalQueue = data.originalQueueIds
      .map((id) => songMap.get(id))
      .filter((s): s is Song => s !== undefined)

    const queueIndex = restoredIndex(data, queue, songMap)
    // Find current song — may be gone
    const currentSong = songMap.get(data.currentSongId) ?? queue[queueIndex]
    const at = { queue, originalQueue, queueIndex, isShuffled: data.shuffle === true }
    // 2.1 could save a song that plays outside its queue
    const placed = queue.some((s) => s.id === currentSong.id) ? at : placeOfHeard(at, currentSong)

    // Validate scalars: repeatMode, seek, currentSongId
    const validRepeatModes = new Set(["none", "all", "one"])
    const repeatMode = validRepeatModes.has(data.repeatMode) ? data.repeatMode : "none"

    const rawSeek = savedPlace(data.currentSongId) ?? data.seek
    const seekRestored =
      currentSong?.id === data.currentSongId &&
      typeof rawSeek === "number" &&
      Number.isFinite(rawSeek) &&
      rawSeek >= 0
        ? rawSeek
        : 0

    set({
      queueSeq: get().queueSeq + 1,
      queue: placed.queue,
      queueIndex: placed.queueIndex,
      currentSong,
      isPlaying: false,
      seek: seekRestored,
      broughtBack: currentSong?.id ?? null,
      duration: currentSong?.duration ?? 0,
      repeatMode,
      // without its old order a queue would be empty once shuffle is switched off
      isShuffled: data.shuffle === true && originalQueue.length > 0,
      originalQueue: placed.originalQueue,
      queuePlaylistId: typeof data.queuePlaylistId === "number" ? data.queuePlaylistId : null,
      queueFrom: readPlace(data.queueFrom),
      queueByHand: Array.isArray(data.queueByHand) ? data.queueByHand.filter((id) => typeof id === "number") : [],
    })
  },
}))