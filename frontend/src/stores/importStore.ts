/* The running import. It lives here so that closing the scan dialog does not end it. */
import { create } from "zustand"
import { api, getAuroraToken, getBaseUrl } from "@/lib/api"
import { errorMessage } from "@/lib/errorMessage"
import { toast } from "@/lib/toast"
import { libraryChanged } from "@/mix/stale"
import { usePlaylistStore } from "@/stores/playlistStore"
import { useSongStore } from "@/stores/songStore"
import type { ScanRequest } from "@/components/scanner/playlistMode"
import type { ScanResult } from "@/types"

/** How often the lists may take in new songs while the import runs. */
const REFRESH_MS = 2000
/** After a stop the backend still writes the files it was reading. */
const SETTLE_MS = 1500

interface ImportState {
  running: boolean
  folderPath: string
  progress: { done: number; total: number; current: string } | null
  result: ScanResult | null
  error: string | null
  /** One folder, or several read one after the other (a phone ticks them). */
  start: (request: ScanRequest | ScanRequest[], watch: boolean) => Promise<void>
  stop: () => void
  /** Forgets the outcome of a finished import. */
  clear: () => void
  /** The one import dialog. It belongs to no page: the page that opened it may go once songs arrive. */
  dialogOpen: boolean
  /** a folder already chosen when the dialog opens */
  chosen: string
  /** the first start is on screen: it shows how the import goes, so the dialog leaves when it begins, and it stays until
   *  the import is done */
  welcoming: boolean
  /** Called when the person leaves the dialog with Done. */
  onDone: (() => void) | null
  openDialog: (onDone?: () => void, chosen?: string) => void
  welcome: (on: boolean) => void
  closeDialog: () => void
}

let abort: AbortController | null = null

function showNewSongs() {
  libraryChanged()
  void useSongStore.getState().takeInNewSongs()
  void usePlaylistStore.getState().fetchPlaylists()
}

/** The `data:` events of a server-sent stream. */
async function* events(res: Response): AsyncGenerator<Record<string, unknown>> {
  const reader = res.body!.getReader()
  const decoder = new TextDecoder()
  let buffer = ""
  for (;;) {
    const { done, value } = await reader.read()
    if (done) return
    buffer += decoder.decode(value, { stream: true })
    const lines = buffer.split("\n")
    buffer = lines.pop() ?? ""
    for (const line of lines) {
      if (!line.startsWith("data: ")) continue
      try {
        yield JSON.parse(line.slice(6))
      } catch {
        // a line that is not ours
      }
    }
  }
}

async function watchFolder(request: ScanRequest) {
  try {
    await api.post("/watch", { path: request.folder_path, folder_playlists: request.folder_playlists === true })
    toast.success("Folder added to watch list", { id: "watched" })
  } catch {
    toast.error("Failed to add folder to watch list")
  }
}

/** What two folders brought, as one. */
function together(a: ScanResult, b: ScanResult): ScanResult {
  const sum = { ...a } as unknown as Record<string, unknown>
  for (const [key, value] of Object.entries(b)) {
    const had = sum[key]
    if (typeof value === "number") sum[key] = ((had as number) ?? 0) + value
    else if (Array.isArray(value)) sum[key] = [...((had as unknown[]) ?? []), ...value]
  }
  return sum as unknown as ScanResult
}

function announce(result: ScanResult) {
  const parts: string[] = []
  if (result.imported) parts.push(`${result.imported} new`)
  if (result.replaced) parts.push(`${result.replaced} upgraded`)
  if (result.playlists_created) parts.push(result.playlists_created === 1 ? "1 playlist" : `${result.playlists_created} playlists`)
  toast.success(parts.length ? `Imported: ${parts.join(", ")}` : "Scan complete — nothing new")
  const failed = result.errors.length
  if (failed) toast.error(`${failed} ${failed === 1 ? "file" : "files"} could not be read`)
}

export const useImportStore = create<ImportState>((set, get) => ({
  running: false,
  folderPath: "",
  progress: null,
  result: null,
  error: null,
  dialogOpen: false,
  chosen: "",
  welcoming: false,
  onDone: null,

  openDialog: (onDone, chosen = "") => set({ dialogOpen: true, onDone: onDone ?? null, chosen }),
  welcome: (welcoming) => set({ welcoming }),
  closeDialog: () => set({ dialogOpen: false, onDone: null }),

  start: async (request, watch) => {
    if (get().running) return
    const requests = [request].flat()
    const controller = new AbortController()
    abort = controller
    set({ running: true, folderPath: requests[0].folder_path, progress: null, result: null, error: null })
    if (get().welcoming) get().closeDialog()
    let refreshed = Date.now()
    /** One folder, to its end. */
    const read = async (request: ScanRequest): Promise<ScanResult> => {
      const token = getAuroraToken()
      const res = await fetch(`${getBaseUrl()}/api/scan/stream`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(token ? { "X-Aurora-Token": token } : {}) },
        body: JSON.stringify(request),
        signal: controller.signal,
      })
      if (!res.ok) {
        const err = await res.json().catch(() => ({ detail: "Unknown error" }))
        throw new Error(err.detail || res.statusText)
      }
      let result: ScanResult | null = null
      for await (const event of events(res)) {
        if (event.type === "total") {
          set({ progress: { done: 0, total: event.total as number, current: "" } })
        } else if (event.type === "progress") {
          const { done, total, current } = event as unknown as NonNullable<ImportState["progress"]>
          set({ progress: { done, total, current } })
          if (Date.now() - refreshed >= REFRESH_MS) {
            refreshed = Date.now()
            showNewSongs()
          }
        } else if (event.type === "done") {
          result = event as unknown as ScanResult
        } else if (event.type === "error") {
          throw new Error(event.message as string)
        }
      }
      // A stream that ends without saying how it went
      if (!result) throw new Error("The scan was interrupted")
      return result
    }
    try {
      let all: ScanResult | null = null
      for (const one of requests) {
        set({ folderPath: one.folder_path })
        const result = await read(one)
        all = all ? together(all, result) : result
      }
      set({ running: false, progress: null, result: all })
      showNewSongs()
      announce(all!)
      if (watch) for (const one of requests) await watchFolder(one)
    } catch (err: unknown) {
      if (controller.signal.aborted) {
        set({ running: false, progress: null, error: "Scan cancelled." })
        setTimeout(showNewSongs, SETTLE_MS)
      } else {
        const message = errorMessage(err) ?? "Failed to scan folder"
        set({ running: false, progress: null, error: message })
        toast.error(message)
        showNewSongs()
      }
    }
  },

  stop: () => {
    if (get().running) abort?.abort()
  },

  clear: () => {
    if (!get().running) set({ folderPath: "", result: null, error: null })
  },
}))
