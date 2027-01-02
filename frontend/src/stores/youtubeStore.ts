/* What a search on YouTube finds, through the yt-dlp the listener has installed. A song that is in the library already is shown, played and
   changed as the library's own. */
import { useSyncExternalStore } from "react"
import { create } from "zustand"
import { api } from "@/lib/api"
import { errorMessage } from "@/lib/errorMessage"
import { guestOf, isGuest, saidToBe, trackOf } from "@/lib/guestSongs"
import { slowly } from "@/lib/slowly"
import { byIds } from "@/lib/songsByIds"
import { toast } from "@/lib/toast"
import { libraryVersion } from "@/mix/stale"
import { useAddonStore } from "@/stores/addonStore"
import { useMenu } from "@/stores/menuStore"
import { usePlayerStore } from "@/stores/playerStore"
import { usePlaylistStore } from "@/stores/playlistStore"
import { useSongStore } from "@/stores/songStore"
import { learn } from "@/stores/soughtStore"
import type { Addon, AddonSearchResponse, ApiResponse, Song } from "@/types"

/** yt-dlp is given half a minute by the server. */
const PATIENCE_MS = 35_000
/** The same search is asked again after this, when the page is opened. */
const FRESH_MS = 10 * 60_000
const MOST = 20
/** What is typed waits for a pause. */
const TYPING_MS = 400

interface YouTubeState {
  query: string
  songs: Song[]
  /** idle: nothing is searched for */
  status: "idle" | "loading" | "here" | "unreachable"
  /** what is wrong with yt-dlp, when that is why there is no answer */
  fault: { said: string; missing: boolean; busy: boolean } | null
  /** ids of the guests on their way into the library */
  adding: ReadonlySet<number>
  setQuery: (query: string) => void
  /** Ask the source for what is typed, unless the answer is here and still good. */
  load: (sourceId: string, options?: { again?: boolean }) => Promise<void>
  /** The song it is in the library; nothing when it did not get there. */
  addToLibrary: (guest: Song, options?: { quiet?: boolean }) => Promise<Song | undefined>
}

/** raised with every question, so that a late answer to an older one is dropped */
let run = 0
/** the last answer, for coming back to it */
let answered: { question: string; songs: Song[]; at: number; version: number } | null = null
/** the question on its way */
let asking: string | null = null
let onItsWay = new AbortController()

/** The answer to a question on its way is not wanted any more. The browser has only six connections to the server, and
 *  a song waits for one of them. */
function forgetQuestion() {
  run++
  asking = null
  onItsWay.abort()
}

/** What is searched for: one letter finds nothing worth showing. */
const wordsOf = (query: string) => (query.trim().length < 2 ? "" : query.trim())

/** The source behind the page; `null` when there is none or it is switched off. */
const sourceIn = (addons: Addon[]): Addon | null => addons.find((a) => a.built_in && a.enabled) ?? null
export const useYouTubeSource = () => useAddonStore((s) => sourceIn(s.addons))

/** The id of the source while it is on and yt-dlp is there; else null. */
const readyIn = (addons: Addon[]) => {
  const source = sourceIn(addons)
  return source?.ready ? source.id : null
}
export const useReadySource = () => useAddonStore((s) => readyIn(s.addons))
export const readySource = () => readyIn(useAddonStore.getState().addons)

/** Opens the page with a search for something. */
export function searchOnYouTube(words: string): void {
  useSongStore.getState().setView({ kind: "youtube" })
  useYouTubeStore.getState().setQuery(words)
}

/** Opens the page with a search for a song, to say which one it is there. */
export function chooseOnYouTube(song: Song): void {
  const film = song.album?.replace(/\s*[([].*$/, "")
  const words = `${song.title.replace(/\s*[([]from .*?[)\]]/i, "")} ${film || song.artist}`
  const { view, setView } = useSongStore.getState()
  setView({ kind: "youtube", chooseFor: { song, from: view } })
  useYouTubeStore.getState().setQuery(words)
}

/** `song` plays as `chosen` from now on. Whether that was kept. */
export async function playAs(song: Song, chosen: Song): Promise<boolean> {
  if (!chosen.external_id) return false
  try {
    const { addonId } = trackOf(chosen)
    await api.put(`/songs/${song.id}/outside`, { addon_id: addonId, id: chosen.external_id, cover: chosen.artwork_url ?? null })
    learn(new Map([[song.id, { cover: chosen.artwork_url ?? null, id: chosen.external_id }]]))
    // the player still holds the sound of the one before
    if (usePlayerStore.getState().currentSong?.id === song.id) usePlayerStore.setState((s) => ({ seek: 0, songStarts: s.songStarts + 1 }))
    return true
  } catch (e) {
    toast.error(errorMessage(e) ?? "That did not work")
    return false
  }
}

/** Another question: that the last one found nothing says nothing about it. */
function turnTo(s: YouTubeState, query: string): Partial<YouTubeState> {
  const words = wordsOf(query)
  if (words === wordsOf(s.query)) return { query }
  return words ? { query, ...(!s.songs.length && { status: "loading" }) } : { query, songs: [], status: "idle" }
}

async function ask(path: string, sourceId: string, asked = new AbortController()): Promise<Song[]> {
  if (typeof navigator !== "undefined" && navigator.onLine === false) throw new Error("Offline")
  const late = setTimeout(() => asked.abort(), PATIENCE_MS)
  const { data } = await api.get<AddonSearchResponse>(path, asked.signal).finally(() => clearTimeout(late))
  const saved = data.tracks.flatMap((t) => t.song_id ?? [])
  // the library's own words for them are nice to have, not needed
  const own = new Map((saved.length ? await byIds(saved).catch(() => []) : []).map((s) => [s.id, s]))
  const songs = data.tracks.map((t) => own.get(t.song_id ?? 0) ?? guestOf(sourceId, t))
  // a list may name a song twice
  return [...new Map(songs.map((s) => [s.id, s])).values()]
}

/** Songs of the source that go well after `song`, which may be any of the library. */
export function similarTo(sourceId: string, song: Song): Promise<Song[]> {
  const to = isGuest(song) ? `id=${encodeURIComponent(song.external_id ?? "")}` : `song=${song.id}`
  return slowly(() => ask(`/addons/${encodeURIComponent(sourceId)}/similar?${to}`, sourceId))
}

/** The library's song takes the guest's place wherever the player holds it. One that plays goes on as it is: another id
    would start it over. */
function showInPlayer(guest: Song, song: Song): void {
  const player = usePlayerStore.getState()
  if (player.currentSong?.id === guest.id) return
  const swap = (s: Song) => (s.id === guest.id ? song : s)
  usePlayerStore.setState({
    queue: player.queue.map(swap),
    originalQueue: player.originalQueue.map(swap),
    queueHistory: player.queueHistory.map(swap),
    queueByHand: player.queueByHand.map((id) => (id === guest.id ? song.id : id)),
  })
}

export const useYouTubeStore = create<YouTubeState>((set, get) => ({
  query: "",
  songs: [],
  status: "idle",
  fault: null,
  adding: new Set(),

  setQuery: (query) => {
    if (!wordsOf(query)) forgetQuestion()
    set((s) => turnTo(s, query))
  },

  load: async (sourceId, { again = false } = {}) => {
    const words = wordsOf(get().query)
    if (!words) return
    const params = new URLSearchParams({ limit: String(MOST), q: words })
    const question = `/addons/${encodeURIComponent(sourceId)}/search?${params}`
    const version = libraryVersion()
    if (!again) {
      if (asking === question) return
      const good = answered?.question === question && answered.version === version && Date.now() - answered.at < FRESH_MS
      if (good) {
        forgetQuestion()
        return set({ songs: answered!.songs, status: "here" })
      }
    }
    forgetQuestion()
    const mine = run
    asking = question
    onItsWay = new AbortController()
    // the same list read anew stays on the page until the new one is there
    set(answered?.question === question ? { songs: answered.songs, status: "here" } : { songs: [], status: "loading" })
    try {
      const songs = await ask(question, sourceId, onItsWay)
      if (mine !== run) return
      answered = { question, songs, at: Date.now(), version }
      set({ songs, status: "here" })
    } catch (e) {
      if (mine !== run) return
      answered = null
      const status = (e as { status?: number })?.status
      const missing = status === 501
      const busy = status === 429
      set({ songs: [], status: "unreachable", fault: missing || busy || status === 424 ? { said: errorMessage(e), missing, busy } : null })
    } finally {
      if (mine === run) asking = null
    }
  },

  addToLibrary: async (guest, { quiet = false } = {}) => {
    if (!isGuest(guest) || get().adding.has(guest.id)) return
    set((s) => ({ adding: new Set(s.adding).add(guest.id) }))
    const { addonId, track } = trackOf(guest)
    try {
      const { data: song } = await api.post<ApiResponse<Song>>(`/addons/${encodeURIComponent(addonId)}/save`, saidToBe(track))
      showInPlayer(guest, song)
      const swap = (songs: Song[]) => songs.map((other) => (other.id === guest.id ? song : other))
      set((s) => ({ songs: swap(s.songs) }))
      // this change of the library is on the page already
      if (answered) answered = { ...answered, songs: swap(answered.songs), version: libraryVersion() }
      if (!quiet) toast.success(`"${song.title}" added to library`)
      void useSongStore.getState().takeInNewSongs()
      // a playlist may have waited for it
      void usePlaylistStore.getState().fetchPlaylists()
      return song
    } catch (e) {
      if ((e as { status?: number })?.status === 409) {
        toast.info(`"${guest.title}" is already in your library`)
        // the page does not know that yet
        answered = null
      } else toast.error(errorMessage(e) ?? `"${guest.title}" could not be added`)
    } finally {
      set((s) => ({ adding: new Set([...s.adding].filter((id) => id !== guest.id)) }))
    }
  },
}))

/** Sees to it that what is typed is asked for, until the returned function is called. */
function attend(changed: () => void): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined
  let last = ""
  const look = () => {
    const sourceId = sourceIn(useAddonStore.getState().addons)?.id
    const words = wordsOf(useYouTubeStore.getState().query)
    // the menu may have changed songs of the library
    const now = JSON.stringify([sourceId, words, useMenu.getState().revision])
    if (now === last) return
    last = now
    clearTimeout(timer)
    if (sourceId && words) timer = setTimeout(() => void useYouTubeStore.getState().load(sourceId), TYPING_MS)
  }
  const online = () => {
    const sourceId = sourceIn(useAddonStore.getState().addons)?.id
    const { status, load } = useYouTubeStore.getState()
    if (sourceId && status === "unreachable") void load(sourceId, { again: true })
  }
  const stops = [useYouTubeStore.subscribe(() => { changed(); look() }), useAddonStore.subscribe(look), useMenu.subscribe(look)]
  window.addEventListener("online", online)
  look()
  return () => {
    clearTimeout(timer)
    stops.forEach((stop) => stop())
    window.removeEventListener("online", online)
  }
}

/** What the page shows. The source is asked only while a page uses this. */
export const useYouTubePage = () => useSyncExternalStore(attend, useYouTubeStore.getState, useYouTubeStore.getState)
