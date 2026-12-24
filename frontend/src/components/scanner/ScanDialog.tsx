import { useState, useEffect, useCallback, useMemo } from "react"
import { onAndroid } from "@/lib/android"
import { outermost } from "@/lib/phoneFolders"
import { musicFolderExample } from "@/lib/musicFolder"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { useSongStore } from "@/stores/songStore"
import { usePlaylistStore } from "@/stores/playlistStore"
import { useImportStore } from "@/stores/importStore"
import { api, ApiError } from "@/lib/api"
import { PhoneFolders } from "./PhoneFolders"
import { PlaylistChoice } from "./PlaylistChoice"
import { playlistMode, scanRequest, type PlaylistMode } from "./playlistMode"

const isTauri = "__TAURI_INTERNALS__" in window

interface FormState {
  folderPath: string
  /** on a phone, the ticked folders take the typed path's place */
  ticked: string[]
  playlistName: string
  chosenPlaylists: PlaylistMode | null
  /** Folders under folderPath that directly hold songs; null while unknown. */
  folders: number | null
  error: string | null
  starting: boolean
  watchFolder: boolean
}

const INITIAL_STATE: FormState = {
  folderPath: "",
  ticked: [],
  playlistName: "",
  chosenPlaylists: null,
  folders: null,
  error: null,
  starting: false,
  watchFolder: true,
}

/** Null when the folder cannot be read; nothing is preselected then. */
async function countSongFolders(folderPath: string): Promise<number | null | "no-folder"> {
  try {
    const res = await api.post<{ data: { folders: number } }>("/scan/folders", { folder_path: folderPath })
    return res.data.folders
  } catch (e) {
    return e instanceof ApiError && e.status === 404 ? "no-folder" : null
  }
}

/** Of all the folders together; null when one of them cannot be counted. */
async function countAll(paths: string[]): Promise<number | null | "no-folder"> {
  const counts = await Promise.all(paths.map(countSongFolders))
  if (counts.includes("no-folder")) return "no-folder"
  return counts.every((n) => typeof n === "number") ? (counts as number[]).reduce((a, b) => a + b, 0) : null
}

/** Mounted once, beside the pages; open it with openDialog of the import store. */
export function ScanDialog() {
  const [state, setState] = useState<FormState>(INITIAL_STATE)
  const open = useImportStore((s) => s.dialogOpen)
  const running = useImportStore((s) => s.running)
  const progress = useImportStore((s) => s.progress)
  const results = useImportStore((s) => s.result)
  const scanError = useImportStore((s) => s.error)
  const scanning = useImportStore((s) => s.folderPath)
  const loading = running || state.starting

  const refetchSongs = useSongStore((s) => s.refetchSongs)
  const fetchPlaylists = usePlaylistStore((s) => s.fetchPlaylists)

  const typed = state.folderPath.trim()
  const paths = useMemo(() => (onAndroid ? outermost(state.ticked) : typed ? [typed] : []), [state.ticked, typed])
  const tick = useCallback((ticked: string[]) => setState((s) => ({ ...s, ticked, folders: null, error: null })), [])
  // a folder was chosen or dropped before the dialog opened
  const chosen = useImportStore((s) => s.chosen)
  const [taken, setTaken] = useState("")
  if (open && chosen && chosen !== taken) {
    setTaken(chosen)
    setState((s) => ({ ...s, folderPath: chosen, folders: null, error: null }))
  }
  if (!open && taken) setTaken("")
  // the first start closes the dialog as the import begins: the ticks are not for the next time
  if (!open && state.ticked.length) setState(INITIAL_STATE)

  // How many folders hold songs, asked once the path stops changing
  useEffect(() => {
    if (!paths.length) return
    let stale = false
    const timer = window.setTimeout(async () => {
      const folders = await countAll(paths)
      // a path still being typed is not yet wrong
      if (!stale) setState((s) => ({ ...s, folders: folders === "no-folder" ? null : folders }))
    }, 400)
    return () => {
      stale = true
      window.clearTimeout(timer)
    }
  }, [paths])
  const mode = playlistMode(state.chosenPlaylists, state.folders)

  const handleScan = async () => {
    if (!paths.length) {
      setState((s) => ({ ...s, error: "Folder path is required" }))
      return
    }
    setState((s) => ({ ...s, starting: true, error: null }))
    // Scan pressed before the count arrived: the preselection needs it
    const folders = state.folders ?? (await countAll(paths))
    if (folders === "no-folder") {
      setState((s) => ({ ...s, starting: false, error: "There is no folder at that place." }))
      return
    }
    const playlists = playlistMode(state.chosenPlaylists, folders)
    setState((s) => ({ ...s, folders, chosenPlaylists: playlists, starting: false }))
    const requests = paths.map((folderPath) => scanRequest({ ...state, folderPath }, playlists))
    void useImportStore.getState().start(requests, state.watchFolder)
  }

  const handleDone = () => {
    const { clear, closeDialog, onDone } = useImportStore.getState()
    clear()
    refetchSongs()
    fetchPlaylists()
    onDone?.()
    closeDialog()
    setState(INITIAL_STATE)
  }

  const handleClose = (open: boolean) => {
    if (open) return
    // a running import goes on; only a finished one is forgotten
    useImportStore.getState().closeDialog()
    useImportStore.getState().clear()
    setState(INITIAL_STATE)
  }

  const handleBrowse = async () => {
    const { open } = await import("@tauri-apps/plugin-dialog")
    const selected = await open({ directory: true })
    if (selected) {
      setState((s) => ({ ...s, folderPath: selected as string, folders: null, error: null }))
    }
  }

  const progressPct = progress && progress.total > 0
    ? Math.round((progress.done / progress.total) * 100)
    : 0

  return (
    <Dialog open={open} onOpenChange={handleClose}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Add a folder</DialogTitle>
        </DialogHeader>

        <form
          onSubmit={(e) => {
            e.preventDefault()
            if (results) handleDone()
            else if (paths.length && !loading) void handleScan()
          }}
        >
        <div className="space-y-4 pt-4">
          {onAndroid ? (
            <div className="space-y-2">
              <p className="dlg-label">Folders with music</p>
              <PhoneFolders ticked={state.ticked} disabled={loading} onTick={tick} />
            </div>
          ) : (
            <div className="space-y-2">
              <label htmlFor="scan-path" className="dlg-label">
                Folder path <span className="text-[var(--danger)]">*</span>
              </label>
              <div className="flex gap-2">
                <Input
                  id="scan-path"
                  autoFocus
                  type="text"
                  placeholder={musicFolderExample(navigator.platform)}
                  value={running ? scanning : state.folderPath}
                  onChange={(e) => setState((s) => ({ ...s, folderPath: e.target.value, folders: null, error: null }))}
                  disabled={loading}
                  className="flex-1"
                />
                {isTauri && (
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={handleBrowse}
                    disabled={loading}
                    className="shrink-0"
                  >
                    Browse…
                  </Button>
                )}
              </div>
            </div>
          )}

          <PlaylistChoice
            mode={mode}
            folders={paths.length ? state.folders : null}
            name={state.playlistName}
            disabled={loading}
            onMode={(chosenPlaylists) => setState((s) => ({ ...s, chosenPlaylists }))}
            onName={(playlistName) => setState((s) => ({ ...s, playlistName }))}
          />

          {/* Watch folder checkbox */}
          <label className="flex items-center gap-2 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={state.watchFolder}
              onChange={(e) => setState((s) => ({ ...s, watchFolder: e.target.checked }))}
              disabled={loading}
              className="w-3.5 h-3.5 rounded border-[var(--hair)] accent-[var(--night-lit)]"
            />
            <span className="text-[13px] text-[var(--text-2)]">
              {paths.length > 1 ? "Auto-watch these folders for new music" : "Auto-watch this folder for new music"}
            </span>
          </label>

          {/* Progress bar */}
          {progress && (
            <div className="space-y-2">
              <div className="flex items-center justify-between text-[13px]">
                <span className="text-[var(--text-2)] truncate max-w-[80%]">
                  {progress.current || "Scanning…"}
                </span>
                <span className="text-[var(--text-3)] tabular-nums flex-shrink-0">
                  {progress.done}/{progress.total}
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

          {running && (
            <p className="text-[13px] text-[var(--text-3)]">You can close this window; songs keep being added.</p>
          )}

          {(state.error ?? scanError) && (
            <div className="text-[13px] text-[var(--danger)]">{state.error ?? scanError}</div>
          )}

          {results && (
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
                    {results.imported} imported
                  </span>
                </div>
                {results.replaced > 0 && (
                  <div className="flex items-center gap-2 text-[13px]">
                    <span
                      className="w-1.5 h-1.5 rounded-full flex-shrink-0"
                      style={{ backgroundColor: "var(--text-2)" }}
                    />
                    <span className="text-[var(--text)] tabular-nums">
                      {results.replaced} upgraded (lower-quality replaced)
                    </span>
                  </div>
                )}
                <div className="flex items-center gap-2 text-[13px]">
                  <span className="w-1.5 h-1.5 rounded-full flex-shrink-0 bg-[var(--text-3)]" />
                  <span className="text-[var(--text-2)] tabular-nums">
                    {results.skipped} skipped
                    {results.skipped_lower_quality > 0 && (
                      <span className="text-[var(--text-3)]">
                        {" "}({results.skipped_lower_quality} lower-quality than library)
                      </span>
                    )}
                  </span>
                </div>
              </div>

              {results.errors.length > 0 && (
                <div className="pt-3" style={{ borderTop: "1px solid var(--hair)" }}>
                  <div className="text-[13px] text-[var(--danger)] mb-2 font-medium">
                    {results.errors.length} error{results.errors.length === 1 ? "" : "s"}
                  </div>
                  <ul className="space-y-1 max-h-[120px] overflow-y-auto">
                    {results.errors.map((err, idx) => (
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
          {results ? (
            <Button type="submit" variant="primary">
              Done
            </Button>
          ) : (
            <>
              <Button
                type="button"
                variant="ghost"
                onClick={running ? useImportStore.getState().stop : () => handleClose(false)}
              >
                {running ? "Stop" : "Cancel"}
              </Button>
              <Button
                type="submit"
                disabled={!paths.length || loading}
                variant="primary"
              >
                {loading ? "Adding…" : "Add"}
              </Button>
            </>
          )}
        </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
