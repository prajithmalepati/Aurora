import { useCallback, useEffect, useRef, useState } from "react"
import { X } from "lucide-react"
import { PhoneFolderPick } from "@/components/scanner/PhoneFolders"
import { AddSongDialog } from "@/components/songs/AddSongDialog"
import { onAndroid } from "@/lib/android"
import { makeFolderPlaylists } from "@/components/folders/makePlaylists"
import { api, ApiError, getAuroraToken, getBaseUrl } from "@/lib/api"
import { musicFolderExample } from "@/lib/musicFolder"
import { phoneName } from "@/lib/phoneFolders"
import { toast } from "@/lib/toast"
import { broughtIn } from "@/lib/waiting"
import { libraryChanged } from "@/mix/stale"
import { showNewSongs, showNewSongsLater, useImportStore } from "@/stores/importStore"
import { usePlaylistStore } from "@/stores/playlistStore"
import { useSongStore } from "@/stores/songStore"
import type { ApiResponse, FolderNode, FolderTreeResponse } from "@/types"
import { Action, Switch } from "../controls"
import type { Setting } from "../setting"
import { commonRoot, folderFacts, slashed, type Watched } from "../folderFacts"
import { useTagFile } from "../useTagFile"
import { useTidyTags } from "../useTidyTags"

interface Look {
  done: number
  total: number
}

/** What a look did with the files. */
interface Looked {
  imported: number
  /** songs the library did not have */
  newSongs: number
  /** songs found again at another path */
  moved: number
  /** second copies of songs the library has */
  copies: number
  /** files it already had */
  known: number
  /** songs whose cover from the folder is new, another or gone */
  covers: number
  /** songs that gave way to a better copy */
  replaced: number
  /** playlists it made for new folders */
  playlists: number
}

/** Reads a folder and tells how far it is. The same call the scan dialog makes. */
export async function look(path: string, signal: AbortSignal, onStep: (step: Look) => void): Promise<Looked> {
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
  let result: Looked | undefined
  for (;;) {
    const { done, value } = await reader.read()
    if (done) {
      if (!result) throw new Error("The scan was interrupted")
      return result
    }
    const lines = (rest + value).split("\n")
    rest = lines.pop() ?? ""
    for (const line of lines) {
      if (!line.startsWith("data: ")) continue
      const step = JSON.parse(line.slice(6)) as {
        type: string; done?: number; total?: number; message?: string
        imported?: number; new_songs?: number; moved?: number; replaced?: number; skipped_exact?: number; skipped_same_format?: number; skipped_lower_quality?: number
        playlists_created?: number; pictures?: number
      }
      if (step.type === "total") onStep({ done: 0, total: step.total ?? 0 })
      if (step.type === "progress") onStep({ done: step.done ?? 0, total: step.total ?? 0 })
      if (step.type === "done") result = {
        imported: step.imported ?? 0,
        newSongs: step.new_songs ?? 0,
        moved: step.moved ?? 0,
        copies: (step.skipped_same_format ?? 0) + (step.skipped_lower_quality ?? 0),
        known: step.skipped_exact ?? 0,
        covers: step.pictures ?? 0,
        replaced: step.replaced ?? 0,
        playlists: step.playlists_created ?? 0,
      }
      if (step.type === "error") throw new Error(step.message)
    }
  }
}

const nameOf = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? path
/** Where a folder is, as the person knows it; on a phone nothing when its name says it all. */
const where = (path: string) => (!onAndroid ? path : phoneName(path) === nameOf(path) ? "" : phoneName(path))
const songs = (n: number) => `${n.toLocaleString()} ${n === 1 ? "song" : "songs"}`

/** What a look found; `before` songs had come along with the folder already. */
export function lookedMessage({ imported, newSongs, moved, copies, known, replaced, playlists, covers }: Looked, name: string, before = 0): string {
  const found = before + moved
  const made = playlists ? `, ${playlists.toLocaleString()} new ${playlists === 1 ? "playlist" : "playlists"}` : ""
  const upgraded = replaced ? `, ${replaced.toLocaleString()} upgraded` : ""
  if (found) return `${songs(found)} found again in ${name}${newSongs ? `, ${newSongs.toLocaleString()} added` : ""}${upgraded}${made}`
  if (newSongs) return `${songs(newSongs)} added from ${name}${upgraded}${made}`
  if (replaced) return `${songs(replaced)} upgraded from ${name}${made}`
  if (imported) return `${songs(imported)} read again in ${name}${made}`
  if (covers) return `Covers updated for ${songs(covers)} in ${name}${made}`
  if (!copies || known) return `Nothing new in ${name}`
  return copies === 1 ? `The song in ${name} is already in your library` : `The ${songs(copies)} in ${name} are already in your library`
}

export function useFolders(): { settings: Setting[]; dialogs: React.ReactNode } {
  const [folders, setFolders] = useState<Watched[] | null>(null)
  const [tree, setTree] = useState<FolderNode[]>([])
  const [looks, setLooks] = useState<Record<number, Look>>({})
  const [choosing, setChoosing] = useState<number | null>(null)
  /** the folders whose playlist switch is on its way */
  const [turning, setTurning] = useState<number[]>([])
  const [songOpen, setSongOpen] = useState(false)
  const [importing, setImporting] = useState(false)
  const stops = useRef(new Map<number, AbortController>())
  const moving = useRef(false)
  const listFile = useRef<HTMLInputElement>(null)
  const tagFile = useTagFile()
  const tidy = useTidyTags()

  const refresh = useCallback(() => {
    void api.get<FolderTreeResponse>("/folders").then((r) => setTree(r.data.folders), () => {})
    return api.get<ApiResponse<Watched[]>>("/watch").then(
      ({ data }) => {
        setFolders(data.sort((a, b) => nameOf(a.folder_path).localeCompare(nameOf(b.folder_path))))
        return data
      },
      () => {
        setFolders([])
        return []
      },
    )
  }, [])
  useEffect(() => {
    const running = stops.current
    void refresh()
    return () => running.forEach((c) => c.abort())
  }, [refresh])

  const forget = (id: number) => setLooks((all) => Object.fromEntries(Object.entries(all).filter(([k]) => Number(k) !== id)))

  /** `shown` is how many songs the row said the folder has. */
  const lookNow = async (id: number, path: string, before = 0, shown?: number) => {
    stops.current.get(id)?.abort()
    const stop = new AbortController()
    stops.current.set(id, stop)
    setLooks((l) => ({ ...l, [id]: { done: 0, total: 0 } }))
    try {
      const result = await look(path, stop.signal, (step) => setLooks((l) => ({ ...l, [id]: step })))
      const count = (await refresh()).find((f) => f.id === id)?.song_count
      // the watcher may have taken songs in since the row was drawn
      const sooner = shown === undefined || count === undefined ? 0 : count - shown - result.newSongs - result.moved - result.replaced
      toast.success(lookedMessage({ ...result, newSongs: result.newSongs + Math.max(0, sooner) }, nameOf(path), before))
    } catch (e) {
      if (!stop.signal.aborted) toast.error(e instanceof Error ? e.message : "The folder could not be read")
    } finally {
      // songs can have come, gone or changed their ids without one being new, and before a stop too
      if (stop.signal.aborted) showNewSongsLater()
      else showNewSongs()
      // a later look into the same folder has its own
      if (stops.current.get(id) === stop) {
        stops.current.delete(id)
        forget(id)
      }
    }
  }

  const watch = async (path: string, playlists?: boolean) => {
    try {
      await api.post("/watch", { path, folder_playlists: playlists })
      await refresh()
      return true
    } catch {
      toast.error(`There is no folder “${path}”`)
      return false
    }
  }

  const remove = async ({ id, folder_path, folder_playlists }: Watched) => {
    stops.current.get(id)?.abort()
    setFolders((all) => all && all.filter((f) => f.id !== id))
    try {
      await api.delete(`/watch/${id}`)
      toast(`${nameOf(folder_path)} removed. Its songs stay in your library.`, {
        duration: 8000,
        action: { label: "Undo", onClick: () => void watch(folder_path, folder_playlists) },
      })
      void refresh()
    } catch {
      toast.error("The folder could not be removed")
      void refresh()
    }
  }

  const wantPlaylists = async (id: number, path: string, on: boolean) => {
    setTurning((ids) => [...ids, id])
    // making them sets the wish too, and says itself how it went
    if (on) await makeFolderPlaylists(slashed(path))
    else await api.post("/watch", { path, folder_playlists: false }).catch(() => toast.error("The setting could not be changed"))
    await refresh()
    setTurning((ids) => ids.filter((i) => i !== id))
  }

  const chooseAgain = async (old: Watched, typed?: string) => {
    let path = typed
    if (path === undefined) {
      // a phone has its list of folders under the row
      if (onAndroid) return setChoosing(old.id)
      if (!("__TAURI_INTERNALS__" in window)) return setChoosing(old.id)
      const { open } = await import("@tauri-apps/plugin-dialog")
      path = ((await open({ directory: true })) as string | null) ?? undefined
    }
    if (!path?.trim() || moving.current) return
    moving.current = true
    let now: { id: number; folder_path: string; moved: number }
    try {
      now = (await api.put<ApiResponse<typeof now>>(`/watch/${old.id}`, { path: path.trim() })).data
    } catch (e) {
      // 409: the old folder is there after all
      const status = e instanceof ApiError ? e.status : 0
      toast.error(
        status === 409 ? `${nameOf(old.folder_path)} is still where it was`
          : status === 404 ? `There is no folder “${path.trim()}”`
          : "The folder could not be moved",
      )
      void refresh()
      return
    } finally {
      moving.current = false
    }
    setChoosing(null)
    if (now.moved) {
      libraryChanged()
      void useSongStore.getState().refetchSongs()
    }
    await refresh()
    void lookNow(now.id, now.folder_path, now.moved)
  }

  const importList = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ""
    if (!file) return
    setImporting(true)
    try {
      const form = new FormData()
      form.append("file", file)
      const { data } = await api.postUpload<{ data: { name: string; matched_count: number; unmatched_paths?: string[]; unsure_count?: number } }>("/playlists/import", form)
      const { said, more } = broughtIn(data.name, data.matched_count, data.unmatched_paths?.length ?? 0, data.unsure_count)
      toast.success(said)
      if (more) toast(more, { duration: 8000 })
      await usePlaylistStore.getState().fetchPlaylists()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "The list could not be read")
    } finally {
      setImporting(false)
    }
  }

  const rows: Setting[] = (folders ?? []).flatMap((folder) => {
    const { id, folder_path: path } = folder
    const step = looks[id]
    const { gone, songs: count, looked } = folderFacts(folder)
    const row: Setting = {
      id: `folder-${id}`,
      group: "folders",
      section: "Your folders",
      name: nameOf(path),
      words: `watch scan rescan refresh import ${path}`,
      line: gone ? (
        <><span className="set-warn">Not found.</span> Moved, renamed, or on a disk that is not connected? Its songs stay. <span className="set-path">{where(path)}</span></>
      ) : step ? (
        <span role="status">{step.total ? `Looking: ${step.done.toLocaleString()} of ${step.total.toLocaleString()} files` : "Looking for files…"}</span>
      ) : (
        <>{count === undefined ? "Looked" : `${count ? songs(count) : "No songs from here yet"}, looked`} {looked} <span className="set-path">{where(path)}</span></>
      ),
      control: (
        <>
          {gone ? <Action go onClick={() => void chooseAgain(folder)}>Choose again</Action>
            : step ? <Action onClick={() => stops.current.get(id)?.abort()}>Stop</Action>
            : <Action onClick={() => void lookNow(id, path, 0, count)}>Look now</Action>}
          <button type="button" className="btn-quiet btn-icon" aria-label={`Remove ${nameOf(path)}`} title="Remove" onClick={() => void remove(folder)}>
            <X className="h-[18px] w-[18px]" strokeWidth={1.75} />
          </button>
        </>
      ),
      below: step ? (
        <div className="set-progress" data-unknown={!step.total || undefined}><i style={{ transform: `scaleX(${step.total ? step.done / step.total : 1})` }} /></div>
      ) : choosing === id ? (
        onAndroid ? <PhoneFolderPick onPick={(picked) => void chooseAgain(folder, picked)} /> : <form className="set-form" onSubmit={(e) => { e.preventDefault(); void chooseAgain(folder, String(new FormData(e.currentTarget).get("path"))) }}>
          <input name="path" type="text" autoFocus className="field" placeholder={musicFolderExample(navigator.platform)} aria-label="Where the folder is now" defaultValue={path} />
          <button className="btn-go btn-sm">Use this folder</button>
        </form>
      ) : undefined,
    }
    if (gone) return row
    const name = `Playlists from ${nameOf(path)}`
    return [row, {
      id: `folder-playlists-${id}`,
      group: "folders",
      section: "Your folders",
      name,
      line: "Makes a playlist of every folder in it, new ones too.",
      words: `watch automatic ${path}`,
      control: <Switch label={name} on={folder.folder_playlists === true} busy={turning.includes(id)} onChange={(on) => void wantPlaylists(id, path, on)} />,
    }]
  })

  const all = tree.reduce((n, f) => n + f.song_count, 0)
  // without the server's counts nobody can tell which songs lie outside the watched folders
  const watched = folders?.every((f) => f.song_count !== undefined) ? folders.reduce((n, f) => n + f.song_count!, 0) : all
  const root = commonRoot(tree)
  if (folders && root && all > watched && !folders.some((f) => root.startsWith(f.folder_path))) {
    rows.push({
      id: "folder-once",
      group: "folders",
      section: "Your folders",
      name: nameOf(root),
      words: "watch scan import",
      line: <>{songs(all - watched)}, read once. New songs there are not noticed. <span className="set-path">{where(root)}</span></>,
      control: <Action onClick={() => void watch(root)}>Keep looking</Action>,
    })
  }

  const addFolder = () => useImportStore.getState().openDialog(() => void refresh())
  // a list, not rows.push: a ref's reader may stand in it, but may not be handed to a function while drawing
  const always: Setting[] = [
    {
      id: "folder-add", group: "folders", section: "Your folders", name: "Add a folder",
      line: "With all folders in it. It can become a playlist too.", words: "scan import music library watch playlist",
      control: <Action go={!rows.length} onClick={addFolder}>Choose a folder</Action>, press: addFolder,
    },
    // a phone gives no path to type or choose
    ...(onAndroid ? [] : [{
      id: "song-add", group: "folders" as const, section: "One at a time", name: "Add one song", line: "A single file from anywhere on this computer.",
      words: "import file", control: <Action onClick={() => setSongOpen(true)}>Choose a file</Action>, press: () => setSongOpen(true),
    }]),
    {
      id: "list-add", group: "folders", section: "One at a time", name: "Bring in a playlist", line: "From another player or service: an M3U, M3U8, CSV or JSON file.",
      words: "import m3u csv json", control: <Action busy={importing} onClick={() => listFile.current?.click()}>{importing ? "Reading…" : "Choose a file"}</Action>,
      press: () => listFile.current?.click(),
    },
    ...tagFile.settings,
    ...tidy.settings,
  ]

  return {
    settings: [...rows, ...always],
    dialogs: (
      <>
        {/* a phone knows files by kind, not by ending, and would gray some of these out; the server says what is no list */}
        <input ref={listFile} type="file" accept={onAndroid ? undefined : ".m3u,.m3u8,.csv,.tsv,.json"} className="hidden" onChange={importList} />
        <AddSongDialog open={songOpen} onOpenChange={setSongOpen} />
        {tagFile.dialogs}
        {tidy.dialogs}
      </>
    ),
  }
}
