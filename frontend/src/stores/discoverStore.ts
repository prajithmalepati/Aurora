/* What the page "Discover" shows: songs of a source Aurora brings along, popular ones or those a search finds. A song
   that is in the library already is shown, played and changed as the library's own. */
import { useSyncExternalStore } from "react"
import { create } from "zustand"
import { api } from "@/lib/api"
import { errorMessage } from "@/lib/errorMessage"
import { guestOf, isGuest, trackOf } from "@/lib/guestSongs"
import { byIds } from "@/lib/songsByIds"
import { toast } from "@/lib/toast"
import { libraryVersion } from "@/mix/stale"
import { useAddonStore } from "@/stores/addonStore"
import { useMenu } from "@/stores/menuStore"
import { usePlayerStore } from "@/stores/playerStore"
import { useSongStore } from "@/stores/songStore"
import type { Addon, AddonSearchResponse, ApiResponse, Song } from "@/types"

/** A source that does not answer within this counts as out of reach. */
const PATIENCE_MS = 15_000
/** What is popular is asked for again after this, when the page is opened. */
const FRESH_MS = 10 * 60_000
const MOST = 50
/** What is typed waits for a pause. */
const TYPING_MS = 400

interface DiscoverState {
  /** `null` is all genres */
  genre: string | null
  query: string
  songs: Song[]
  status: "loading" | "here" | "unreachable"
  /** ids of the guests on their way into the library */
  adding: ReadonlySet<number>
  choose: (genre: string | null) => void
  setQuery: (query: string) => void
  /** Ask the source for what is chosen, unless the answer is here and still good. */
  load: (sourceId: string, options?: { again?: boolean }) => Promise<void>
  addToLibrary: (guest: Song) => Promise<void>
}

/** raised with every question, so that a late answer to an older one is dropped */
let run = 0
/** the last answer, for coming back to it */
let answered: { question: string; songs: Song[]; at: number; version: number } | null = null
/** the question on its way */
let asking: string | null = null

/** What is searched for: one letter finds nothing worth showing. */
export const wordsOf = (query: string) => (query.trim().length < 2 ? "" : query.trim())

/** The source behind the page; `null` when it is switched off, `undefined` while that is not known. */
function sourceIn(addons: Addon[]): Addon | null | undefined {
  if (!addons.length) return undefined
  return addons.find((a) => a.built_in && a.enabled) ?? null
}
export const useDiscoverSource = () => useAddonStore((s) => sourceIn(s.addons))

const openDiscover = () => useSongStore.getState().setView({ kind: "discover" })

const OFFER = { label: "Play free music from Discover", onPress: openDiscover }
/** The way to Discover for a place with no songs; `null` when it is switched off. */
export const useDiscoverOffer = () => (useDiscoverSource() ? OFFER : null)

/** Another question: that the last one found nothing says nothing about it. */
function turnTo(s: DiscoverState, genre: string | null, query: string): Partial<DiscoverState> {
  const same = genre === s.genre && wordsOf(query) === wordsOf(s.query)
  return { genre, query, ...(!same && !s.songs.length && { status: "loading" }) }
}

function inTime<T>(answer: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout>
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("No answer")), PATIENCE_MS)
  })
  return Promise.race([answer, late]).finally(() => clearTimeout(timer))
}

async function ask(path: string, sourceId: string): Promise<Song[]> {
  if (typeof navigator !== "undefined" && navigator.onLine === false) throw new Error("Offline")
  const { data } = await inTime(api.get<AddonSearchResponse>(path))
  const saved = data.tracks.flatMap((t) => t.song_id ?? [])
  // the library's own words for them are nice to have, not needed
  const own = new Map((saved.length ? await inTime(byIds(saved)).catch(() => []) : []).map((s) => [s.id, s]))
  const songs = data.tracks.map((t) => own.get(t.song_id ?? 0) ?? guestOf(sourceId, t))
  // a list may name a song twice
  return [...new Map(songs.map((s) => [s.id, s])).values()]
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

export const useDiscoverStore = create<DiscoverState>((set, get) => ({
  genre: null,
  query: "",
  songs: [],
  status: "loading",
  adding: new Set(),

  choose: (genre) => set((s) => turnTo(s, genre, "")),
  setQuery: (query) => set((s) => turnTo(s, s.genre, query)),

  load: async (sourceId, { again = false } = {}) => {
    const { genre, query } = get()
    const words = wordsOf(query)
    const params = new URLSearchParams({ limit: String(MOST), ...(words ? { q: words } : genre ? { genre } : {}) })
    const question = `/addons/${encodeURIComponent(sourceId)}/${words ? "search" : "popular"}?${params}`
    const version = libraryVersion()
    if (!again) {
      if (asking === question) return
      const good = answered?.question === question && answered.version === version && Date.now() - answered.at < FRESH_MS
      if (good) {
        // the answer to a question asked meanwhile is not wanted any more
        run++
        asking = null
        return set({ songs: answered!.songs, status: "here" })
      }
    }
    const mine = ++run
    asking = question
    // the same list read anew stays on the page until the new one is there
    set(answered?.question === question ? { songs: answered.songs, status: "here" } : { songs: [], status: "loading" })
    try {
      const songs = await ask(question, sourceId)
      if (mine !== run) return
      answered = { question, songs, at: Date.now(), version }
      set({ songs, status: "here" })
    } catch {
      if (mine !== run) return
      answered = null
      set({ songs: [], status: "unreachable" })
    } finally {
      if (mine === run) asking = null
    }
  },

  addToLibrary: async (guest) => {
    if (!isGuest(guest) || get().adding.has(guest.id)) return
    set((s) => ({ adding: new Set(s.adding).add(guest.id) }))
    const { addonId, track } = trackOf(guest)
    try {
      const { data: song } = await api.post<ApiResponse<Song>>(`/addons/${encodeURIComponent(addonId)}/save`, {
        title: track.title,
        artist: track.artist,
        album: track.album,
        duration: track.duration,
        external_id: track.id,
        artwork_url: track.artworkURL,
      })
      showInPlayer(guest, song)
      const swap = (songs: Song[]) => songs.map((other) => (other.id === guest.id ? song : other))
      set((s) => ({ songs: swap(s.songs) }))
      // this change of the library is on the page already
      if (answered) answered = { ...answered, songs: swap(answered.songs), version: libraryVersion() }
      toast.success(`"${song.title}" added to library`)
      void useSongStore.getState().takeInNewSongs()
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

/** Sees to it that what is chosen is asked for, until the returned function is called. */
function attend(changed: () => void): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined
  let last = ""
  const look = () => {
    const sourceId = sourceIn(useAddonStore.getState().addons)?.id
    const { genre, query } = useDiscoverStore.getState()
    const words = wordsOf(query)
    // the menu may have changed songs of the library
    const now = JSON.stringify([sourceId, genre, words, useMenu.getState().revision])
    if (now === last) return
    last = now
    clearTimeout(timer)
    if (sourceId) timer = setTimeout(() => void useDiscoverStore.getState().load(sourceId), words ? TYPING_MS : 0)
  }
  const online = () => {
    const sourceId = sourceIn(useAddonStore.getState().addons)?.id
    const { status, load } = useDiscoverStore.getState()
    if (sourceId && status === "unreachable") void load(sourceId, { again: true })
  }
  const stops = [useDiscoverStore.subscribe(() => { changed(); look() }), useAddonStore.subscribe(look), useMenu.subscribe(look)]
  window.addEventListener("online", online)
  look()
  return () => {
    clearTimeout(timer)
    stops.forEach((stop) => stop())
    window.removeEventListener("online", online)
  }
}

/** What Discover shows. The source is asked only while a page uses this. */
export const useDiscoverPage = () => useSyncExternalStore(attend, useDiscoverStore.getState, useDiscoverStore.getState)
