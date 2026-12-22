import { useCallback, useEffect, useRef, useState } from "react"
import { X } from "lucide-react"
import { ScanDialog } from "@/components/scanner/ScanDialog"
import { AddSongDialog } from "@/components/songs/AddSongDialog"
import { api, getAuroraToken, getBaseUrl } from "@/lib/api"
import { musicFolderExample } from "@/lib/musicFolder"
import { toast } from "@/lib/toast"
import { libraryChanged } from "@/mix/stale"
import { usePlaylistStore } from "@/stores/playlistStore"
import { useSongStore } from "@/stores/songStore"
import type { ApiResponse, FolderNode, FolderTreeResponse, WatchedFolder } from "@/types"
import { Action } from "../controls"
import type { Setting } from "../setting"
import { ago, commonRoot, songsUnder } from "../folderFacts"
import { useTagFile } from "../useTagFile"

interface Look {
  done: number
  total: number
}

/** Reads a folder and tells how far it is. The same call the scan dialog makes. */
async function look(path: string, signal: AbortSignal, onStep: (step: Look) => void): Promise<number> {
  const token = getAuroraToken()
  const res = await fetch(`${getBaseUrl()}/api/scan/stream`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(token ? { "X-Aurora-Token": token } : {}) },
    body: JSON.stringify({ folder_path: path }),
    signal,
  })
  if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { detail?: string }).detail ?? res.statusText)
  const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader()
  let rest = ""
  let added = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) return added
    const lines = (rest + value).split("\n")
    rest = lines.pop() ?? ""
    for (const line of lines) {
      if (!line.startsWith("data: ")) continue
      const step = JSON.parse(line.slice(6)) as { type: string; done?: number; total?: number; imported?: number; message?: string }
      if (step.type === "total") onStep({ done: 0, total: step.total ?? 0 })
      if (step.type === "progress") onStep({ done: step.done ?? 0, total: step.total ?? 0 })
      if (step.type === "done") added = step.imported ?? 0
      if (step.type === "error") throw new Error(step.message)
    }
  }
}

const nameOf = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? path
const songs = (n: number) => `${n.toLocaleString()} ${n === 1 ? "song" : "songs"}`

export function useFolders(): { settings: Setting[]; dialogs: React.ReactNode } {
  const [folders, setFolders] = useState<WatchedFolder[] | null>(null)
  const [tree, setTree] = useState<FolderNode[]>([])
  const [gone, setGone] = useState<number[]>([])
  const [looks, setLooks] = useState<Record<number, Look>>({})
  const [choosing, setChoosing] = useState<number | null>(null)
  const [scanOpen, setScanOpen] = useState(false)
  const [songOpen, setSongOpen] = useState(false)
  const [importing, setImporting] = useState(false)
  const stops = useRef(new Map<number, AbortController>())
  const listFile = useRef<HTMLInputElement>(null)
  const tagFile = useTagFile()

  const refresh = useCallback(async () => {
    void api.get<FolderTreeResponse>("/folders").then((r) => setTree(r.data.folders), () => {})
    try {
      const { data } = await api.get<ApiResponse<WatchedFolder[]>>("/watch")
      setFolders(data.sort((a, b) => nameOf(a.folder_path).localeCompare(nameOf(b.folder_path))))
      // the server does not say whether a folder is still there; adding one again changes nothing, and fails if it is not
      const missing = await Promise.all(data.filter((f) => f.is_active).map((f) => api.post("/watch", { path: f.folder_path }).then(() => 0, () => f.id)))
      setGone(missing.filter(Boolean))
    } catch {
      setFolders([])
    }
  }, [])
  useEffect(() => {
    const running = stops.current
    void refresh()
    return () => running.forEach((c) => c.abort())
  }, [refresh])

  const forget = (id: number) => setLooks((all) => Object.fromEntries(Object.entries(all).filter(([k]) => Number(k) !== id)))

  const lookNow = async (id: number, path: string) => {
    const stop = new AbortController()
    stops.current.set(id, stop)
    setLooks((l) => ({ ...l, [id]: { done: 0, total: 0 } }))
    try {
      const added = await look(path, stop.signal, (step) => setLooks((l) => ({ ...l, [id]: step })))
      void api.post(`/watch/${id}/scan`, {}).then(refresh, () => {})
      if (added) {
        libraryChanged()
        void useSongStore.getState().refetchSongs()
      }
      toast.success(added ? `${songs(added)} added from ${nameOf(path)}` : `Nothing new in ${nameOf(path)}`)
    } catch (e) {
      if (!stop.signal.aborted) toast.error(e instanceof Error ? e.message : "The folder could not be read")
    } finally {
      stops.current.delete(id)
      forget(id)
    }
  }

  const watch = async (path: string) => {
    try {
      await api.post("/watch", { path })
      await refresh()
      return true
    } catch {
      toast.error(`There is no folder “${path}”`)
      return false
    }
  }

  const remove = async ({ id, folder_path }: WatchedFolder) => {
    stops.current.get(id)?.abort()
    setFolders((all) => all && all.filter((f) => f.id !== id))
    try {
      await api.delete(`/watch/${id}`)
      toast(`${nameOf(folder_path)} removed. Its songs stay in your library.`, {
        duration: 8000,
        action: { label: "Undo", onClick: () => void watch(folder_path) },
      })
      void refresh()
    } catch {
      toast.error("The folder could not be removed")
      void refresh()
    }
  }

  const chooseAgain = async (old: WatchedFolder, typed?: string) => {
    let path = typed
    if (path === undefined) {
      if (!("__TAURI_INTERNALS__" in window)) return setChoosing(old.id)
      const { open } = await import("@tauri-apps/plugin-dialog")
      path = ((await open({ directory: true })) as string | null) ?? undefined
    }
    if (!path?.trim() || !(await watch(path.trim()))) return
    setChoosing(null)
    await api.delete(`/watch/${old.id}`).catch(() => {})
    await refresh()
    const { data } = await api.get<ApiResponse<WatchedFolder[]>>("/watch")
    const now = data.find((f) => f.folder_path.replace(/[\\/]$/, "") === path.trim().replace(/[\\/]$/, ""))
    if (now) void lookNow(now.id, now.folder_path)
  }

  const importList = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ""
    if (!file) return
    setImporting(true)
    try {
      const form = new FormData()
      form.append("file", file)
      const { data } = await api.postUpload<{ data: { name: string; matched_count: number; unmatched_paths?: string[] } }>("/playlists/import", form)
      toast.success(`“${data.name}” is there, with ${songs(data.matched_count)}`)
      if (data.unmatched_paths?.length) toast(`${songs(data.unmatched_paths.length)} of the list are not in your library`, { duration: 6000 })
      await usePlaylistStore.getState().fetchPlaylists()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "The list could not be read")
    } finally {
      setImporting(false)
    }
  }

  const rows: Setting[] = (folders ?? []).map((folder) => {
    const { id, folder_path: path, last_scan_at } = folder
    const step = looks[id]
    const missing = gone.includes(id)
    const count = songsUnder(tree, path)
    return {
      id: `folder-${id}`,
      group: "folders",
      section: "Your folders",
      name: nameOf(path),
      words: `watch scan rescan refresh import ${path}`,
      line: missing ? (
        <><span className="set-warn">Not found.</span> Moved, renamed, or on a disk that is not connected? <span className="set-path">{path}</span></>
      ) : step ? (
        <span role="status">{step.total ? `Looking: ${step.done.toLocaleString()} of ${step.total.toLocaleString()} files` : "Looking for files…"}</span>
      ) : (
        <>{count === null ? "No songs from here yet" : songs(count)}{last_scan_at ? `, looked ${ago(last_scan_at)}` : ". New ones are added by themselves"} <span className="set-path">{path}</span></>
      ),
      control: (
        <>
          {missing ? <Action go onClick={() => void chooseAgain(folder)}>Choose again</Action>
            : step ? <Action onClick={() => stops.current.get(id)?.abort()}>Stop</Action>
            : <Action onClick={() => void lookNow(id, path)}>Look now</Action>}
          <button type="button" className="btn-quiet btn-icon" aria-label={`Remove ${nameOf(path)}`} title="Remove" onClick={() => void remove(folder)}>
            <X className="h-4 w-4" strokeWidth={1.75} />
          </button>
        </>
      ),
      below: step ? (
        <div className="set-progress" data-unknown={!step.total || undefined}><i style={{ transform: `scaleX(${step.total ? step.done / step.total : 1})` }} /></div>
      ) : choosing === id ? (
        <form className="set-form" onSubmit={(e) => { e.preventDefault(); void chooseAgain(folder, String(new FormData(e.currentTarget).get("path"))) }}>
          <input name="path" type="text" autoFocus className="field" placeholder={musicFolderExample(navigator.platform)} aria-label="Where the folder is now" defaultValue={path} />
          <button className="btn-go btn-sm">Use this folder</button>
        </form>
      ) : undefined,
    }
  })

  const all = tree.reduce((n, f) => n + f.song_count, 0)
  const watched = (folders ?? []).reduce((n, f) => n + (songsUnder(tree, f.folder_path) ?? 0), 0)
  const root = commonRoot(tree)
  if (folders && root && all > watched && !folders.some((f) => root.startsWith(f.folder_path))) {
    rows.push({
      id: "folder-once",
      group: "folders",
      section: "Your folders",
      name: nameOf(root),
      words: "watch scan import",
      line: <>{songs(all - watched)}, read once. New songs there are not noticed. <span className="set-path">{root}</span></>,
      control: <Action onClick={() => void watch(root)}>Keep looking</Action>,
    })
  }

  rows.push(
    {
      id: "folder-add", group: "folders", section: "Your folders", name: "Add a folder",
      line: "With all folders in it. It can become a playlist too.", words: "scan import music library watch playlist genre",
      control: <Action go={!rows.length} onClick={() => setScanOpen(true)}>Choose a folder</Action>, press: () => setScanOpen(true),
    },
    {
      id: "song-add", group: "folders", section: "One at a time", name: "Add one song", line: "A single file from anywhere on this computer.",
      words: "import file", control: <Action onClick={() => setSongOpen(true)}>Choose a file</Action>, press: () => setSongOpen(true),
    },
    {
      id: "list-add", group: "folders", section: "One at a time", name: "Bring in a playlist", line: "From another player: an M3U, M3U8 or JSON file.",
      words: "import m3u json", control: <Action busy={importing} onClick={() => listFile.current?.click()}>{importing ? "Reading…" : "Choose a file"}</Action>,
      press: () => listFile.current?.click(),
    },
    ...tagFile.settings,
  )

  return {
    settings: rows,
    dialogs: (
      <>
        <input ref={listFile} type="file" accept=".m3u,.m3u8,.json" className="hidden" onChange={importList} />
        <ScanDialog open={scanOpen} onOpenChange={setScanOpen} onScanComplete={() => void refresh()} />
        <AddSongDialog open={songOpen} onOpenChange={setSongOpen} />
        {tagFile.dialogs}
      </>
    ),
  }
}
