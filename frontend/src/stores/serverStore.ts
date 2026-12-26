/* The user's own music servers. A password or key passes through here to the sidecar and is not kept. */
import { create } from "zustand"
import { api, ApiError, getAuroraToken, getBaseUrl } from "@/lib/api"
import { sourceOf } from "@/lib/songSource"
import { toast } from "@/lib/toast"
import { libraryChanged } from "@/mix/stale"
import { usePlayerStore } from "@/stores/playerStore"
import { usePlaylistStore } from "@/stores/playlistStore"
import { useSmartPlaylistStore } from "@/stores/smartPlaylistStore"
import { useSongStore } from "@/stores/songStore"
import { useTagStore } from "@/stores/tagStore"
import type { ApiResponse, Server } from "@/types"

export interface SignIn {
  url: string
  username?: string
  password?: string
  api_key?: string
  /** `webdav` for cloud storage */
  kind?: "webdav"
  /** cloud storage: the folder to look in, as the sign-in listed it */
  folder?: string
}

export interface Folder {
  path: string
  name: string
}

/** What went wrong, and the field it belongs under. */
export interface Problem {
  field: "url" | "secret"
  message: string
}

/** What removing a server takes with it. */
export interface Footprint {
  songs: number
  tags: number
  playlist_entries: number
  plays: number
}

/** What one pass over a server did. */
export interface Pass {
  added: number
  updated: number
  restored: number
  missing: number
  complete: boolean
}

export const NO_MUSIC = "Signed in, but there are no music files yet."

export const STOPPED = "The sync was cancelled"
const STALE_MS = 3_600_000

export function problemOf(e: unknown): Problem {
  const message = e instanceof Error ? e.message : "The server could not be added"
  const code = e instanceof ApiError ? e.body.code : undefined
  return { field: code === "wrong_credentials" ? "secret" : "url", message }
}

export const counted = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`

const songs = (n: number) => counted(n, "song")

export function removalText({ songs: n, tags, playlist_entries, plays }: Footprint): string {
  const goes = [
    n && songs(n),
    tags && `${counted(tags, "tag")} on them`,
    playlist_entries && `${counted(playlist_entries, "place")} in playlists`,
    plays && `${counted(plays, "play")} in your history`,
  ].filter((part): part is string => !!part)
  const last = goes.pop()
  const what = last ? `This takes ${goes.length ? `${goes.join(", ")} and ${last}` : last} out of your library.` : "It has no songs in your library."
  return `${what} This cannot be undone. Nothing changes on the server.`
}

/** `emptyStorage`: cloud storage that had no song before this pass. */
export function passMessage({ added, updated, restored, missing }: Pass, name: string, emptyStorage = false): string {
  if (emptyStorage && !added) return NO_MUSIC
  const parts = [
    added && `${songs(added)} added from ${name}`,
    updated && `${songs(updated)} changed`,
    restored && `${songs(restored)} back`,
    missing && `${songs(missing)} no longer there`,
  ].filter(Boolean)
  return parts.length ? parts.join(", ") : `Nothing new on ${name}`
}

/** Reads a server's songs, telling how many it has come to. */
async function sync(
  id: number,
  signal: AbortSignal,
  on: { count: (done: number) => void; listed: () => void; tags: (read: number, of: number) => void },
): Promise<Pass> {
  const token = getAuroraToken()
  const res = await fetch(`${getBaseUrl()}/api/servers/${id}/sync`, {
    method: "POST",
    headers: token ? { "X-Aurora-Token": token } : {},
    signal,
  })
  if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { detail?: string }).detail ?? res.statusText)
  const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader()
  let rest = ""
  for (;;) {
    const { done, value } = await reader.read()
    if (done) throw new Error("The reading broke off")
    const lines = (rest + value).split("\n")
    rest = lines.pop() ?? ""
    for (const line of lines) {
      if (!line.startsWith("data: ")) continue
      const step = JSON.parse(line.slice(6)) as Pass & { type: string; done?: number; read?: number; of?: number; message?: string; code?: string }
      if (step.type === "progress") {
        if (step.of === undefined) on.count(step.done ?? 0)
        else on.tags(step.read ?? 0, step.of)
      }
      if (step.type === "listed") on.listed()
      if (step.type === "done") return step
      if (step.type === "error") throw new ApiError(step.message ?? "could not be read", res.status, { code: step.code })
    }
  }
}

/** Everything that shows songs, tags or playlists is read again. */
function reloadLibrary() {
  libraryChanged()
  void useSongStore.getState().refetchSongs()
  void useTagStore.getState().fetchTags()
  void usePlaylistStore.getState().fetchPlaylists()
  void useSmartPlaylistStore.getState().fetchSmartPlaylists()
}

/** Takes a removed server's songs out of the queue, the playing one last. */
function leaveQueue(id: number) {
  const gone = (source: string) => {
    const from = sourceOf(source)
    return from.kind === "server" && from.id === id
  }
  const player = () => usePlayerStore.getState()
  for (let i = player().queue.length - 1; i >= 0; i--) {
    if (i !== player().queueIndex && gone(player().queue[i].source)) player().removeFromQueue(i, { quiet: true })
  }
  const { currentSong, queueIndex } = player()
  if (currentSong && gone(currentSong.source)) player().removeFromQueue(queueIndex)
}

interface ServerState {
  servers: Server[]
  /** songs read so far, by server, while one is being read */
  reading: Record<number, number>
  /** cloud storage: tags read, of those to read */
  tags: Record<number, { read: number; of: number }>
  /** Cloud storage: signs in and says which folders there are, keeping nothing. */
  testStorage: (form: SignIn) => Promise<{ folders: Folder[] } | Problem>
  fetchServers: () => Promise<void>
  /** Signs in, keeps the server and starts reading it. */
  connect: (form: SignIn) => Promise<Problem | null>
  signInAgain: (id: number, form: SignIn) => Promise<Problem | null>
  /** `quiet` says nothing when it works, or when the server cannot be reached. */
  lookNow: (id: number, quiet?: boolean) => Promise<void>
  /** At the start: reads again what was read over an hour ago. */
  readStale: () => Promise<void>
  stop: (id: number) => void
  footprint: (id: number) => Promise<Footprint>
  remove: (id: number) => Promise<void>
}

const stops = new Map<number, AbortController>()

export const useServerStore = create<ServerState>((set, get) => ({
  servers: [],
  reading: {},
  tags: {},

  testStorage: async (form) => {
    try {
      return { folders: (await api.post<ApiResponse<{ folders: Folder[] }>>("/servers/test", form)).data.folders }
    } catch (e) {
      return problemOf(e)
    }
  },

  // the app works without it
  fetchServers: () =>
    api.get<ApiResponse<Server[]>>("/servers").then((r) => set({ servers: r.data }), () => {}),

  connect: async (form) => {
    let server: Server
    try {
      server = (await api.post<ApiResponse<Server>>("/servers", form)).data
    } catch (e) {
      return problemOf(e)
    }
    set((s) => ({ servers: [...s.servers, server] }))
    void get().lookNow(server.id)
    return null
  },

  signInAgain: async (id, form) => {
    try {
      await api.put(`/servers/${id}`, form)
    } catch (e) {
      return problemOf(e)
    }
    void get().lookNow(id)
    return null
  },

  readStale: async () => {
    await get().fetchServers()
    const stale = get().servers.filter(
      (s) => !s.syncing && !s.sign_in_again && !(Date.now() - Date.parse(s.last_sync_at ?? "") < STALE_MS),
    )
    await Promise.all(stale.map((s) => get().lookNow(s.id, true)))
  },

  lookNow: async (id, quiet = false) => {
    if (stops.has(id)) return
    const stop = new AbortController()
    stops.set(id, stop)
    const count = (done: number) => set((s) => ({ reading: { ...s.reading, [id]: done } }))
    const name = () => get().servers.find((s) => s.id === id)?.name ?? "the server"
    count(0)
    const before = get().servers.find((s) => s.id === id)
    const emptyStorage = before?.kind === "webdav" && before.song_count === 0
    try {
      const pass = await sync(id, stop.signal, {
        count,
        // the files are all there; their tags and covers follow
        listed: reloadLibrary,
        tags: (read, of) => set((s) => ({ tags: { ...s.tags, [id]: { read, of } } })),
      })
      if (pass.added || pass.updated || pass.restored || pass.missing || get().tags[id]) reloadLibrary()
      if (pass.complete) {
        if (!quiet) toast.success(passMessage(pass, name(), emptyStorage))
      }
      else toast(`Not everything on ${name()} could be read. ${passMessage(pass, name())}.`, { duration: 8000 })
    } catch (e) {
      // what was read before the end stays
      reloadLibrary()
      const unreachable = e instanceof ApiError && e.body.code === "unreachable"
      if (!stop.signal.aborted && !(quiet && unreachable)) toast.error(`${name()}: ${e instanceof Error ? e.message : "could not be read"}`)
    } finally {
      await get().fetchServers()
      stops.delete(id)
      const others = <T>(of: Record<number, T>) => Object.fromEntries(Object.entries(of).filter(([k]) => Number(k) !== id))
      set((s) => ({ reading: others(s.reading), tags: others(s.tags) }))
    }
  },

  stop: (id) => stops.get(id)?.abort(),

  footprint: async (id) => {
    try {
      // without `confirm` the answer only says what would go
      await api.delete(`/servers/${id}`)
    } catch (e) {
      if (e instanceof ApiError && e.status === 409 && e.body.data) return e.body.data as Footprint
      throw e
    }
    throw new Error("The server was not asked first")
  },

  remove: async (id) => {
    await api.delete(`/servers/${id}?confirm=true`)
    set((s) => ({ servers: s.servers.filter((x) => x.id !== id) }))
    leaveQueue(id)
    const shown = sourceOf(useSongStore.getState().sourceFilter)
    if (shown.kind === "server" && shown.id === id) useSongStore.getState().setSourceFilter(null)
    reloadLibrary()
  },
}))
