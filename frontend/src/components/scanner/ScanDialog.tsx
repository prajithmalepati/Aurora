import { useState, useRef, useEffect } from "react"
import { musicFolderExample } from "@/lib/musicFolder"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import type { ScanResult } from "@/types"
import { useSongStore } from "@/stores/songStore"
import { usePlaylistStore } from "@/stores/playlistStore"
import { toast } from "@/lib/toast"
import { api, getBaseUrl, getAuroraToken } from "@/lib/api"
import { libraryChanged } from "@/mix/stale"
import { PlaylistChoice } from "./PlaylistChoice"
import { playlistMode, scanRequest, type PlaylistMode } from "./playlistMode"

const isTauri = "__TAURI_INTERNALS__" in window

interface ScanDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  onScanComplete?: () => void
}

interface ScanProgress {
  done: number
  total: number
  current: string
}

interface ScanState {
  folderPath: string
  playlistName: string
  chosenPlaylists: PlaylistMode | null
  /** Folders under folderPath that directly hold songs; null while unknown. */
  folders: number | null
  results: ScanResult | null
  loading: boolean
  error: string | null
  progress: ScanProgress | null
  watchFolder: boolean
  importGenreTags: boolean
}

const INITIAL_STATE: ScanState = {
  folderPath: "",
  playlistName: "",
  chosenPlaylists: null,
  folders: null,
  results: null,
  loading: false,
  error: null,
  progress: null,
  watchFolder: false,
  importGenreTags: false,
}

/** Null when the folder cannot be read; nothing is preselected then. */
async function countSongFolders(folderPath: string): Promise<number | null> {
  try {
    const res = await api.post<{ data: { folders: number } }>("/scan/folders", { folder_path: folderPath })
    return res.data.folders
  } catch {
    return null
  }
}

export function ScanDialog({ open, onOpenChange, onScanComplete }: ScanDialogProps) {
  const [state, setState] = useState<ScanState>(INITIAL_STATE)
  const abortRef = useRef<AbortController | null>(null)

  const refetchSongs = useSongStore((s) => s.refetchSongs)
  const fetchPlaylists = usePlaylistStore((s) => s.fetchPlaylists)

  const folderPath = state.folderPath.trim()
  // How many folders hold songs, asked once the path stops changing
  useEffect(() => {
    if (!folderPath) return
    let stale = false
    const timer = window.setTimeout(async () => {
      const folders = await countSongFolders(folderPath)
      if (!stale) setState((s) => ({ ...s, folders }))
    }, 400)
    return () => {
      stale = true
      window.clearTimeout(timer)
    }
  }, [folderPath])
  const mode = playlistMode(state.chosenPlaylists, state.folders)

  const handleScan = async () => {
    if (!state.folderPath.trim()) {
      setState((s) => ({ ...s, error: "Folder path is required" }))
      return
    }

    setState((s) => ({ ...s, loading: true, error: null, progress: null }))

    const controller = new AbortController()
    abortRef.current = controller

    try {
      // Scan pressed before the count arrived: the preselection needs it
      const folders = state.folders ?? (await countSongFolders(folderPath))
      const playlists = playlistMode(state.chosenPlaylists, folders)
      setState((s) => ({ ...s, folders, chosenPlaylists: playlists }))
      const res = await fetch(`${getBaseUrl()}/api/scan/stream`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(getAuroraToken() ? { "X-Aurora-Token": getAuroraToken()! } : {}) },
        body: JSON.stringify(scanRequest(state, playlists)),
        signal: controller.signal,
      })

      if (!res.ok) {
        const err = await res.json().catch(() => ({ detail: "Unknown error" }))
        throw new Error(err.detail || res.statusText)
      }

      const reader = res.body!.getReader()
      const decoder = new TextDecoder()
      let buffer = ""

      // eslint-disable-next-line no-constant-condition
      while (true) {
        const { done, value } = await reader.read()
        if (done) break

        buffer += decoder.decode(value, { stream: true })
        const lines = buffer.split("\n")
        buffer = lines.pop() ?? ""

        for (const line of lines) {
          if (!line.startsWith("data: ")) continue
          let data: Record<string, unknown>
          try {
            data = JSON.parse(line.slice(6))
          } catch {
            continue
          }

          if (data.type === "total") {
            setState((s) => ({ ...s, progress: { done: 0, total: data.total as number, current: "" } }))
          } else if (data.type === "progress") {
            setState((s) => ({
              ...s,
              progress: {
                done: data.done as number,
                total: data.total as number,
                current: data.current as string,
              },
            }))
          } else if (data.type === "done") {
            const result = data as unknown as ScanResult & { type: string }
            libraryChanged()
            setState((s) => ({ ...s, loading: false, results: result, progress: null }))
            const parts: string[] = []
            if (result.imported) parts.push(`${result.imported} new`)
            if (result.replaced) parts.push(`${result.replaced} upgraded`)
            if (result.playlists_created) parts.push(`${result.playlists_created} playlists`)
            toast.success(parts.length ? `Imported: ${parts.join(", ")}` : "Scan complete — nothing new")
          } else if (data.type === "error") {
            throw new Error(data.message as string)
          }
        }
      }
    } catch (err: unknown) {
      if (err instanceof Error && err.name === "AbortError") {
        setState((s) => ({ ...s, loading: false, error: "Scan cancelled.", progress: null }))
      } else {
        const message = err instanceof Error ? err.message : "Failed to scan folder"
        setState((s) => ({ ...s, loading: false, error: message, progress: null }))
        toast.error(message)
      }
    } finally {
      abortRef.current = null
    }
  }

  const handleCancel = () => {
    abortRef.current?.abort()
  }

  const handleDone = async () => {
    // If "watch this folder" is checked, register the folder
    if (state.watchFolder && state.folderPath.trim()) {
      try {
        await api.post("/watch", { path: state.folderPath.trim(), folder_playlists: mode === "folders" })
        toast.success("Folder added to watch list")
      } catch {
        toast.error("Failed to add folder to watch list")
      }
    }
    refetchSongs()
    fetchPlaylists()
    onScanComplete?.()
    onOpenChange(false)
    setState(INITIAL_STATE)
  }

  const handleClose = (open: boolean) => {
    if (!open && abortRef.current) {
      abortRef.current.abort()
    }
    onOpenChange(open)
    if (!open) {
      setState(INITIAL_STATE)
    }
  }

  const handleBrowse = async () => {
    const { open } = await import("@tauri-apps/plugin-dialog")
    const selected = await open({ directory: true })
    if (selected) {
      setState((s) => ({ ...s, folderPath: selected as string, folders: null, error: null }))
    }
  }

  const progressPct = state.progress && state.progress.total > 0
    ? Math.round((state.progress.done / state.progress.total) * 100)
    : 0

  return (
    <Dialog open={open} onOpenChange={handleClose}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Scan a music folder</DialogTitle>
          <DialogDescription>
            Select a folder to scan for music files.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 pt-4">
          <div className="space-y-2">
            <label className="text-[13px] font-medium">
              Folder path <span className="text-[var(--danger)]">*</span>
            </label>
            <div className="flex gap-2">
              <Input
                type="text"
                placeholder={musicFolderExample(navigator.platform)}
                value={state.folderPath}
                onChange={(e) => setState((s) => ({ ...s, folderPath: e.target.value, folders: null, error: null }))}
                disabled={state.loading}
                className="flex-1"
              />
              {isTauri && (
                <Button
                  type="button"
                  variant="ghost"
                  onClick={handleBrowse}
                  disabled={state.loading}
                  className="shrink-0"
                >
                  Browse…
                </Button>
              )}
            </div>
          </div>

          <PlaylistChoice
            mode={mode}
            folders={folderPath ? state.folders : null}
            name={state.playlistName}
            disabled={state.loading}
            onMode={(chosenPlaylists) => setState((s) => ({ ...s, chosenPlaylists }))}
            onName={(playlistName) => setState((s) => ({ ...s, playlistName }))}
          />

          {/* Watch folder checkbox */}
          <label className="flex items-center gap-2 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={state.watchFolder}
              onChange={(e) => setState((s) => ({ ...s, watchFolder: e.target.checked }))}
              disabled={state.loading}
              className="w-3.5 h-3.5 rounded border-[var(--hair)] accent-[var(--night-lit)]"
            />
            <span className="text-[13px] text-[var(--text-2)]">
              Auto-watch this folder for new music
            </span>
          </label>

          {/* Genre-as-tags checkbox */}
          <div className="space-y-1">
            <label className="flex items-center gap-2 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={state.importGenreTags}
                onChange={(e) => setState((s) => ({ ...s, importGenreTags: e.target.checked }))}
                disabled={state.loading}
                className="w-3.5 h-3.5 rounded border-[var(--hair)] accent-[var(--night-lit)]"
              />
              <span className="text-[13px] text-[var(--text-2)]">
                Import genre as tags
              </span>
            </label>
            <p className="pl-[22px] text-[13px] text-[var(--text-3)]">
              Adds each file&apos;s genre as a plain tag. Your files are never changed.
            </p>
          </div>

          {/* Progress bar */}
          {state.progress && (
            <div className="space-y-2">
              <div className="flex items-center justify-between text-[13px]">
                <span className="text-[var(--text-2)] truncate max-w-[80%]">
                  {state.progress.current || "Scanning…"}
                </span>
                <span className="text-[var(--text-3)] tabular-nums flex-shrink-0">
                  {state.progress.done}/{state.progress.total}
                </span>
              </div>
              <div
                className="h-1 rounded-full overflow-hidden"
                style={{ background: "var(--fill-soft)" }}
              >
                <div
                  className="h-full rounded-full transition-[width] duration-150"
                  style={{
                    width: `${progressPct}%`,
                    background: "var(--night-lit)",
                  }}
                />
              </div>
            </div>
          )}

          {state.error && (
            <div className="text-[13px] text-[var(--danger)]">{state.error}</div>
          )}

          {state.results && (
            <div
              className="rounded-lg p-4 space-y-3"
              style={{
                background: "var(--fill-soft)",
                boxShadow: "inset 0 0 0 1px var(--hair)",
              }}
            >
              <div className="space-y-1.5">
                <div className="flex items-center gap-2 text-[13px]">
                  <span
                    className="w-1.5 h-1.5 rounded-full flex-shrink-0"
                    style={{ backgroundColor: "var(--night-lit)" }}
                  />
                  <span className="text-[var(--text)] tabular-nums">
                    {state.results.imported} imported
                  </span>
                </div>
                {state.results.replaced > 0 && (
                  <div className="flex items-center gap-2 text-[13px]">
                    <span
                      className="w-1.5 h-1.5 rounded-full flex-shrink-0"
                      style={{ backgroundColor: "var(--text-2)" }}
                    />
                    <span className="text-[var(--text)] tabular-nums">
                      {state.results.replaced} upgraded (lower-quality replaced)
                    </span>
                  </div>
                )}
                <div className="flex items-center gap-2 text-[13px]">
                  <span className="w-1.5 h-1.5 rounded-full flex-shrink-0 bg-[var(--text-3)]" />
                  <span className="text-[var(--text-2)] tabular-nums">
                    {state.results.skipped} skipped
                    {state.results.skipped_lower_quality > 0 && (
                      <span className="text-[var(--text-3)]">
                        {" "}({state.results.skipped_lower_quality} lower-quality than library)
                      </span>
                    )}
                  </span>
                </div>
              </div>

              {state.results.errors.length > 0 && (
                <div className="pt-3" style={{ borderTop: "1px solid var(--hair)" }}>
                  <div className="text-[13px] text-[var(--danger)] mb-2 font-medium">
                    {state.results.errors.length} error{state.results.errors.length === 1 ? "" : "s"}
                  </div>
                  <ul className="space-y-1 max-h-[120px] overflow-y-auto">
                    {state.results.errors.map((err, idx) => (
                      <li key={idx} className="text-[13px] text-[var(--text-2)] font-mono">
                        <span className="text-[var(--text)]">{err.file}:</span>{" "}
                        {err.error}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}
        </div>

        <DialogFooter className="pt-5">
          {state.results ? (
            <Button onClick={handleDone} variant="primary">
              Done
            </Button>
          ) : (
            <>
              <Button
                type="button"
                variant="ghost"
                onClick={state.loading ? handleCancel : () => handleClose(false)}
                disabled={false}
              >
                {state.loading ? "Cancel" : "Close"}
              </Button>
              <Button
                onClick={handleScan}
                disabled={!state.folderPath.trim() || state.loading}
                variant="primary"
              >
                {state.loading ? "Scanning…" : "Scan"}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
