import { sourceOf } from "@/lib/songSource"
import { create } from "zustand"
import type { Song } from "@/types"
import { api } from "@/lib/api"
import { placeBack, putBack } from "@/lib/putBack"
import { toast } from "@/lib/toast"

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
  (["queue", "originalQueue", "queueIndex", "repeatMode", "isShuffled", "queuePlaylistId", "queueByHand"] as const)
    .every((field) => s[field] === kept?.[field])

function savePlace(s: PlayerState, seek: number): void {
  try {
    localStorage.setItem(PLACE_SAVE_KEY, JSON.stringify({ songId: s.currentSong?.id, seek }))
  } catch {
    // the whole save says when there is no room
  }
}

/** The place written since the whole save, if it is of the same song. */
function savedPlace(songId: number): number | undefined {
  try {
    const place = JSON.parse(localStorage.getItem(PLACE_SAVE_KEY) ?? "null")
    return place?.songId === songId ? place.seek : undefined
  } catch {
    return undefined
  }
}

/** Write current queue state to localStorage. */
function saveQueueToStorage(get: () => PlayerState, seekOverride?: number): void {
  const s = get()
  if (!s.currentSong || s.queue.length === 0) return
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
  }
  try {
    localStorage.setItem(QUEUE_SAVE_KEY, JSON.stringify(shape))
    localStorage.removeItem(PLACE_SAVE_KEY)
    kept = s
    toldFull = false
  } catch {
    // an older queue must not come back in place of this one
    kept = null
    try { localStorage.removeItem(QUEUE_SAVE_KEY) } catch { /* no storage at all */ }
    if (!toldFull) toast.error("This queue could not be saved for next time.")
    toldFull = true
  }
}

/** A song is playable if it has a local file or is streamed from an add-on or a server. */
export function isPlayable(song: { file_path?: string | null; source?: string }): boolean {
  return !!song.file_path || sourceOf(song.source).kind !== "file"
}

/** Repeat-one, or repeat-all over a single entry: the song follows itself, so
 *  `currentSong.id` never changes and the audio hook has to loop it. */
export function loopsCurrentSong(s: { repeatMode: "none" | "all" | "one"; queue: unknown[] }): boolean {
  return s.repeatMode === "one" || (s.repeatMode === "all" && s.queue.length === 1)
}

/** Where the song last played stands: the nearest copy before `from`, else the nearest after it, else -1. */
function nearestCopy(queue: Song[], id: number, from: number): number {
  for (let i = Math.min(from, queue.length) - 1; i >= 0; i--) if (queue[i].id === id) return i
  return queue.findIndex((s, i) => i >= from && s.id === id)
}

/** The current song's place in the restored `queue`. The saved data is untrusted: its
 *  `currentIndex` counts only when it is a place that holds that song. */
function restoredIndex(data: QueuePersistShape, queue: Song[], known: Map<number, Song>, id: number): number {
  const saved = Number.isInteger(data.currentIndex) && data.currentIndex >= 0 ? data.currentIndex : 0
  // its place once the songs that no longer exist are left out
  const at = data.queueIds.slice(0, saved).filter((i) => known.has(i)).length
  return data.queueIds[saved] === id ? at : Math.max(nearestCopy(queue, id, at), 0)
}

const removeOneById = (list: Song[], id: number) => {
  const i = list.findIndex((s) => s.id === id)
  return i === -1 ? list : [...list.slice(0, i), ...list.slice(i + 1)]
}

/** What Undo needs of a queue that is about to go. */
type KeptQueue = Pick<PlayerState, "queue" | "originalQueue" | "queueIndex" | "isShuffled" | "queuePlaylistId" | "queueByHand" | "currentSong">

const keptQueue = ({ queue, originalQueue, queueIndex, isShuffled, queuePlaylistId, queueByHand, currentSong }: PlayerState): KeptQueue =>
  ({ queue, originalQueue, queueIndex, isShuffled, queuePlaylistId, queueByHand, currentSong })

const insertAt = (list: Song[], at: number, song: Song) => [...list.slice(0, at), song, ...list.slice(at)]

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

/** The audio hook starts a song when `currentSong.id` changes. A queue can hold
 *  one song in neighbouring places, so those starts are counted separately. A
 *  one-song queue is left to `loopsCurrentSong`. */
const songStartsAfter = (
  s: { songStarts: number; currentSong: Song | null; queue: Song[] },
  nextSong: Song,
) => (s.queue.length > 1 && s.currentSong?.id === nextSong.id ? s.songStarts + 1 : s.songStarts)

export type SleepTimer =
  | { mode: "minutes"; endsAt: number }
  | { mode: "end-of-track" }
  | null

let sleepTimeout: ReturnType<typeof setTimeout> | null = null

interface PlayerState {
  sleepTimer: SleepTimer
  currentSong: Song | null
  /** Raised when the queue moves from a song to the same song. */
  songStarts: number
  /** Raised when the queue is replaced or emptied: songs still on their way belong to the old one. */
  queueSeq: number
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
  isBuffering: boolean
  isCrossfading: boolean
  crossfadeFromTitle: string | null
  setIsBuffering: (v: boolean) => void
  setCrossfading: (crossfading: boolean, fromTitle?: string) => void

  /** `at` says which copy of `song` was pressed, as a place in `queue`. */
  playSong: (song: Song, queue?: Song[], playlistId?: number | null, at?: number) => void
  togglePlay: () => void
  next: () => void
  /** Manual Next: advances even while the end-of-track sleep timer is armed. */
  skip: () => void
  setSleepTimer: (timer: SleepTimer) => void
  clearSleepTimer: () => void
  previous: () => void
  /** Play another song of the queue, leaving the queue and shuffle as they are. */
  jumpTo: (index: number) => void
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
  clearQueue: () => void
  restoreQueue: (allSongs: Song[], saved?: QueuePersistShape) => void
  restoreQueueFromServer: () => Promise<void>
}

function loadStoredVolume(): number {
  const stored = parseFloat(localStorage.getItem("aurora-volume") ?? "")
  return !isNaN(stored) && stored >= 0 && stored <= 1 ? stored : 0.7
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
  queueSeq: 0,
  sleepTimer: null,
  queue: [],
  queueIndex: 0,
  queueHistory: [],
  isPlaying: false,
  volume: _initVol,
  preMuteVolume: _initVol > 0 ? _initVol : 0.7,
  seek: 0,
  duration: 0,
  repeatMode: "none" as "none" | "all" | "one",
  isShuffled: false,
  originalQueue: [],
  queuePlaylistId: null,
  queueByHand: [],
  isBuffering: false,
  isCrossfading: false,
  crossfadeFromTitle: null,

  playSong: (song, queue, playlistId = null, at) => {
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
    const thrownAway = !sameQueue && old.queue.some((s) => old.queueByHand.includes(s.id))
    set({
      queueSeq: get().queueSeq + 1,
      queueByHand: sameQueue ? old.queueByHand : [],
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
    if (sleepTimer?.mode === "end-of-track") {
      set({ isPlaying: false, sleepTimer: null })
      saveQueueToStorage(get)
      return
    }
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

  previous: () => {
    const { queue, queueIndex, seek, queueHistory } = get()
    if (seek > 3) {
      set({ seek: 0 })
      saveQueueToStorage(get)
      return
    }
    // Try history first — pop the last played song
    if (queueHistory.length > 0) {
      const historySong = queueHistory[queueHistory.length - 1]
      const idx = nearestCopy(queue, historySong.id, queueIndex)
      set({
        currentSong: historySong,
        songStarts: songStartsAfter(get(), historySong),
        queueIndex: idx >= 0 ? idx : queueIndex,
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
      set({ seek: 0 })
    }
  },

  setVolume: (v) => {
    const clamped = Math.max(0, Math.min(1, v))
    localStorage.setItem("aurora-volume", String(clamped))
    if (clamped > 0) {
      set({ volume: clamped, preMuteVolume: clamped })
    } else {
      set({ volume: clamped })
    }
  },

  toggleMute: () => {
    const { volume, preMuteVolume } = get()
    if (volume > 0) {
      localStorage.setItem("aurora-volume", "0")
      set({ volume: 0, preMuteVolume: volume })
    } else {
      const restored = preMuteVolume > 0 ? preMuteVolume : 0.7
      localStorage.setItem("aurora-volume", String(restored))
      set({ volume: restored })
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
    })
    // Clear persisted queue on stop
    kept = null
    try { localStorage.removeItem(QUEUE_SAVE_KEY) } catch { /* */ }
  },

  setIsBuffering: (v) => set({ isBuffering: v }),

  setCrossfading: (crossfading, fromTitle) => set({
    isCrossfading: crossfading,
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
    const { isShuffled, queue, currentSong, originalQueue } = get()
    if (queue.length === 0) return
    if (!isShuffled) {
      const shuffled = shuffleArray(queue)
      const newIndex = shuffled.findIndex((s) => s.id === currentSong?.id)
      set({
        isShuffled: true,
        originalQueue: queue,
        queue: shuffled,
        queueIndex: newIndex >= 0 ? newIndex : 0,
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
    const { queue, queueIndex, isShuffled, originalQueue } = get()
    set({ queueByHand: get().queueByHand.concat(added.map((s) => s.id)) })
    // Insert after current song
    const newQueue = [...queue]
    newQueue.splice(queueIndex + 1, 0, ...added)
    // If shuffled, also update originalQueue so toggling off preserves the insert
    if (isShuffled && originalQueue.length > 0) {
      const newOrig = [...originalQueue]
      newOrig.splice(queueIndex + 1, 0, ...added)
      set({ queue: newQueue, originalQueue: newOrig })
    } else {
      set({ queue: newQueue })
    }
    saveQueueToStorage(get)
  },

  addToQueue: (songs) => {
    const added = [songs].flat().filter(isPlayable)
    if (added.length === 0) return
    const { isShuffled, originalQueue } = get()
    set({ queue: get().queue.concat(added), queueByHand: get().queueByHand.concat(added.map((s) => s.id)) })
    if (isShuffled && originalQueue.length > 0) {
      set({ originalQueue: originalQueue.concat(added) })
    }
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
        isPlaying: true,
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
        const place = placeBack(now.queue, queue, index)
        const at = originalQueue.findIndex((s) => s.id === removed.id)
        set({
          queue: putBack(now.queue, queue, index),
          queueIndex: place <= now.queueIndex ? now.queueIndex + 1 : now.queueIndex,
          originalQueue: isShuffled && at >= 0 ? putBack(now.originalQueue, originalQueue, at) : now.originalQueue,
        })
        saveQueueToStorage(get)
      })
    }
  },

  clearQueue: () => {
    const old = keptQueue(get())
    set({ queueSeq: get().queueSeq + 1 })
    const current = get().currentSong
    if (current) {
      set({ queue: [current], queueIndex: 0, queueByHand: [] })
      saveQueueToStorage(get)
      if (old.queue.length > 1) toast.undo("Queue cleared", () => bringBack(old))
    } else {
      get().stop()
    }
  },

  restoreQueueFromServer: async () => {
    const raw = localStorage.getItem(QUEUE_SAVE_KEY)
    if (!raw) return
    let data: Partial<QueuePersistShape>
    try {
      data = JSON.parse(raw)
    } catch {
      return
    }
    if (!Array.isArray(data.queueIds) || !Array.isArray(data.originalQueueIds)) return
    const ids = [...new Set([data.currentSongId, ...data.queueIds, ...data.originalQueueIds])]
      .filter((id): id is number => typeof id === "number")
    if (ids.length === 0) return
    try {
      const songs: Song[] = []
      for (let start = 0; start < ids.length; start += RESTORE_BATCH) {
        const res = await api.post<{ data: Song[] }>("/songs/by-ids", { ids: ids.slice(start, start + RESTORE_BATCH) })
        // Something started (or the saved data changed) while the request was in flight.
        if (get().currentSong !== null) return
        if (localStorage.getItem(QUEUE_SAVE_KEY) !== raw) return
        for (const song of res.data) songs.push(song)
      }
      get().restoreQueue(songs, data as QueuePersistShape)
    } catch (e: unknown) {
      console.error("Queue restore failed:", e)
    }
  },

  restoreQueue: (allSongs: Song[], saved?: QueuePersistShape) => {
    let data: QueuePersistShape
    if (saved) {
      data = saved
    } else {
      const raw = localStorage.getItem(QUEUE_SAVE_KEY)
      if (!raw) return
      try {
        data = JSON.parse(raw)
      } catch {
        return
      }
    }
    // Guard against malformed shape (valid JSON, wrong keys)
    if (!Array.isArray(data.queueIds) || !Array.isArray(data.originalQueueIds)) {
      return
    }
    // Build ID → Song lookup
    const songMap = new Map(allSongs.map((s) => [s.id, s]))

    // Map queue IDs, silently drop missing
    const queue = data.queueIds
      .map((id) => songMap.get(id))
      .filter((s): s is Song => s !== undefined)

    if (queue.length === 0) return

    // Map originalQueue IDs (for shuffle state)
    const originalQueue = data.originalQueueIds
      .map((id) => songMap.get(id))
      .filter((s): s is Song => s !== undefined)

    // Find current song — may have been deleted
    const currentSong = songMap.get(data.currentSongId) ?? queue[0]
    const queueIndex = restoredIndex(data, queue, songMap, currentSong.id)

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
      queue,
      queueIndex,
      currentSong,
      isPlaying: false,
      seek: seekRestored,
      duration: currentSong?.duration ?? 0,
      repeatMode,
      isShuffled: data.shuffle,
      originalQueue,
      queuePlaylistId: data.queuePlaylistId,
      queueByHand: Array.isArray(data.queueByHand) ? data.queueByHand.filter((id) => typeof id === "number") : [],
    })
  },
}))