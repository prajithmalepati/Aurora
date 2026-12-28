import { errorMessage } from "@/lib/errorMessage"
import { ViewHeader } from "@/components/layout/ViewHeader"
import { useEffect, useState, useCallback, useMemo, useRef } from "react"
import { folderTops, folderTrail } from "@/lib/folderTops"
import { useSorted, type Order } from "@/lib/useSorted"
import type { FolderNode, Song, FolderTreeResponse } from "@/types"
import { usePlayerStore } from "@/stores/playerStore"
import { useReveal } from "@/stores/revealStore"
import { api } from "@/lib/api"
import { shuffled } from "@/lib/shuffled"
import { findSongs } from "@/lib/finder"
import { menuProps } from "@/components/menu/menuProps"
import { MoreButton } from "@/components/menu/MoreButton"
import { useMenu } from "@/stores/menuStore"
import { folderTarget } from "@/components/menu/targets"
import { SongTable } from "@/components/songs/SongTable"
import { Skeleton } from "@/components/ui/skeleton"
import { Nothing } from "@/components/ui/Nothing"
import { useImportStore } from "@/stores/importStore"
import { readFolder, type FolderList } from "./folderSongs"
import { ChevronRight, ChevronDown, FolderOpen } from "lucide-react"

/** The order the server gives a folder's songs in. */
const BY_TITLE: Order = { field: "title", order: "asc" }
const NONE: Song[] = []
/** px of a folder in the tree: one more than the shown one is in sight */
const ROW = 32

export function FoldersView() {
  const playSong = usePlayerStore((state) => state.playSong)

  // Folder tree state
  const [tree, setTree] = useState<FolderNode[]>([])
  const [treeLoading, setTreeLoading] = useState(true)
  const [treeError, setTreeError] = useState<string | null>(null)

  // Navigation state
  const [currentPath, setCurrentPath] = useState<string | null>(null)

  // Song listing state
  const [list, setList] = useState<FolderList | null>(null)
  const [recursive, setRecursive] = useState(true)
  const [songsAttempt, setSongsAttempt] = useState(0)
  const key = `${songsAttempt}\n${recursive}\n${currentPath}`
  // until the folder asked for has answered, what was shown stays
  const pending = !!currentPath && list?.key !== key
  const songsError = currentPath && list?.key === key ? list.error : null
  const partial = !!currentPath && !!list && !list.whole
  const { songs: sorted, sort, sorting } = useSorted(currentPath && list ? list.songs : NONE, "folders", BY_TITLE)
  // the first songs by title are not the first in another order
  const asCame = sorting.sortField === BY_TITLE.field && sorting.sortOrder === BY_TITLE.order
  const songs = partial && !asCame ? NONE : sorted
  // the search is about the folder it was typed in
  const [typed, setTyped] = useState<{ path: string | null; value: string }>({ path: null, value: "" })
  const find = typed.path === currentPath ? typed.value : ""
  const setFind = (value: string) => setTyped({ path: currentPath, value })
  const found = useMemo(() => findSongs(songs, find), [songs, find])
  const total = currentPath && list ? list.total : 0

  // Tree expansion state
  const [expandedPaths, setExpandedPaths] = useState<Set<string>>(new Set())

  const readTree = () =>
    Promise.all([
      api.get<FolderTreeResponse>("/folders"),
      // without the watched folders the tree still starts where the songs are
      api.get<{ data: { folder_path: string }[] }>("/watch").catch(() => ({ data: [] })),
    ]).then(([folders, watched]) => folderTops(folders.data.folders, watched.data.map((w) => w.folder_path)))

  // Fetch the tree on mount, and again when asked to, and show the first of its tops
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    readTree()
      .then((tops) => {
        setTreeError(null)
        setTree(tops)
        setTreeLoading(false)
        if (!tops.length) return
        // unless the menu has sent the page somewhere already
        setCurrentPath((path) => path ?? tops[0].path)
        setExpandedPaths((prev) => new Set([...prev, tops[0].path]))
      })
      .catch((err: unknown) => {
        setTreeError(errorMessage(err))
        setTreeLoading(false)
      })
  }, [attempt])

  // Fetch songs when currentPath changes
  const drop = useRef(() => {})
  useEffect(() => {
    if (!currentPath) return
    drop.current = readFolder(key, currentPath, recursive, setList)
    return () => drop.current()
  }, [currentPath, recursive, key])

  const visit = useMenu((s) => s.visit)
  useEffect(() => {
    if (!visit || !("folder" in visit)) return
    useMenu.setState({ visit: null })
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the menu asked for this folder
    setCurrentPath(visit.folder)
  }, [visit])

  const trail = useMemo(() => (currentPath ? folderTrail(tree, currentPath) : []), [tree, currentPath])
  // the way down to the folder shown is open, however it was reached
  const [openedFor, setOpenedFor] = useState("")
  const way = trail.slice(0, -1).map((node) => node.path).join("\n")
  if (way !== openedFor) {
    setOpenedFor(way)
    setExpandedPaths((prev) => new Set([...prev, ...(way ? way.split("\n") : [])]))
  }

  // after the menu changed songs, read again what is shown, where it stands
  const revision = useMenu((s) => s.revision)
  const shown = useRef({ currentPath, recursive, key })
  useEffect(() => {
    shown.current = { currentPath, recursive, key }
  }, [currentPath, recursive, key])
  useEffect(() => {
    if (!revision) return
    readTree().then(setTree, () => {})
    const { currentPath: path, recursive, key } = shown.current
    if (!path) return
    drop.current()
    // all at once, so that the list does not shrink under the reader; one that was whole stays when this fails
    drop.current = readFolder(
      key,
      path,
      recursive,
      (next) => setList((was) => (next.error && was?.whole && was.key === next.key ? was : next)),
      { first: false },
    )
  }, [revision])

  // Play, Shuffle and a row act on every song of the folder: while only the first are here, they wait for the rest
  const [waiting, setWaiting] = useState(false)
  const presses = useRef(0)
  const withAll = useCallback(
    (act: (songs: Song[]) => void) => {
      const press = ++presses.current
      setWaiting(false)
      if (!list || list.whole) return act(found)
      const queue = usePlayerStore.getState().queueSeq
      setWaiting(true)
      void list.all.then((all) => {
        if (press !== presses.current) return
        setWaiting(false)
        // unless something else was started meanwhile
        if (all && usePlayerStore.getState().queueSeq === queue) act(findSongs(sort(all), find))
      })
    },
    [list, found, sort, find],
  )

  const play = useCallback(
    (song: Song, list: Song[]) =>
      playSong(song, list, null, undefined, currentPath ? { kind: "folder", path: currentPath } : undefined),
    [playSong, currentPath],
  )

  const handlePlaySong = useCallback(
    (song: Song) => withAll((all) => play(all.find((s) => s.id === song.id) ?? song, all)),
    [withAll, play],
  )

  const handlePlayAll = useCallback(() => {
    if (!pending) withAll((all) => void (all.length && play(all[0], all)))
  }, [pending, withAll, play])

  const handleShuffleAll = useCallback(() => {
    if (pending) return
    withAll((all) => {
      const mixed = shuffled(all)
      if (mixed.length) play(mixed[0], mixed)
    })
  }, [pending, withAll, play])

  // "Show in list" may ask for a song that is in a folder below, or that the search hides
  useEffect(
    () =>
      useReveal.subscribe(({ reveal }) => {
        if (!reveal) return
        setRecursive(true)
        setTyped({ path: null, value: "" })
      }),
    [],
  )

  // the tree says where the page is, so that folder stays in sight in it
  const branches = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const box = branches.current
    const row = box?.querySelector("[aria-current]")
    if (!box || !row || typeof ResizeObserver === "undefined") return
    const show = () => {
      const [at, view] = [row.getBoundingClientRect(), box.getBoundingClientRect()]
      if (at.top < view.top) box.scrollTop -= view.top - at.top + ROW
      else if (at.bottom > view.bottom) box.scrollTop += at.bottom - view.bottom + ROW
    }
    show()
    // the covers that come above the list take room from the tree
    const observer = new ResizeObserver(show)
    observer.observe(box)
    return () => observer.disconnect()
  }, [currentPath, treeLoading])

  const toggleExpand = (path: string) => {
    setExpandedPaths((prev) => {
      const next = new Set(prev)
      if (next.has(path)) {
        next.delete(path)
      } else {
        next.add(path)
      }
      return next
    })
  }

  // Render a folder node in the tree
  const renderFolderNode = (node: FolderNode, depth: number = 0) => {
    const isExpanded = expandedPaths.has(node.path)
    const hasSubfolders = node.subfolders && node.subfolders.length > 0

    return (
      <div key={node.path}>
        <div className="has-more relative" {...menuProps(() => folderTarget(node.path))}>
        <button
          onClick={() => {
            if (hasSubfolders) {
              toggleExpand(node.path)
            }
            setCurrentPath(node.path)
          }}
          aria-current={currentPath === node.path || undefined}
          title={node.path.replace(/^\/(?=[a-z]:)/i, "")}
          className={`group relative w-full flex items-center gap-1.5 pr-2 py-[6px] rounded-[10px] text-left text-[var(--text-2)] hover:text-[var(--text)] transition-colors duration-150 ${
            currentPath === node.path
              ? "text-[var(--text)] bg-white/[0.05]"
              : ""
          }`}
          style={{ paddingLeft: `${4 + depth * 10}px` }}
        >
          <span
            className="absolute inset-0 rounded-[10px] opacity-0 group-hover:opacity-100 transition-opacity duration-150 pointer-events-none"
            style={{ background: "var(--fill-soft)" }}
            aria-hidden="true"
          />
          <span className="relative z-10 flex-shrink-0">
            {hasSubfolders ? (
              isExpanded ? (
                <ChevronDown className="h-3.5 w-3.5 text-[var(--text-3)]" strokeWidth={1.5} />
              ) : (
                <ChevronRight className="h-3.5 w-3.5 text-[var(--text-3)]" strokeWidth={1.5} />
              )
            ) : (
              <span className="block w-3.5" />
            )}
          </span>
          <span className="relative z-10 flex-shrink-0 text-[var(--text-3)]">
            <FolderOpen className="h-3.5 w-3.5" strokeWidth={1.5} />
          </span>
          <span className="relative z-10 flex-1 min-w-0 truncate text-[13px] font-medium">
            {node.name}
          </span>
          <span className="more-under relative z-10 text-[13px] tabular-nums text-[var(--text-3)] group-hover:text-[var(--text-2)] transition-colors duration-150">
            {node.song_count}
          </span>
        </button>
        <MoreButton
          target={() => folderTarget(node.path)}
          label={`More for ${node.name}`}
          className="absolute right-1 top-0.5 z-20"
        />
        </div>
        {isExpanded && hasSubfolders && (
          <div>
            {node.subfolders!.map((sub) => renderFolderNode(sub, depth + 1))}
          </div>
        )}
      </div>
    )
  }

  if (!treeLoading && !tree.length) {
    return (
      <div className="pb-4">
        <ViewHeader title="Folders" shelf={{ songs: [], onPlay: handlePlaySong }} />
        <div className="px-4">
          {treeError ? (
            <Nothing place={{ kind: "unreadable", what: "folders" }} onAction={() => setAttempt((n) => n + 1)} />
          ) : (
            <Nothing place={{ kind: "no-folders" }} onAction={() => useImportStore.getState().openDialog(() => setAttempt((n) => n + 1))} />
          )}
        </div>
      </div>
    )
  }

  // how many a search finds is known when the whole folder is here
  const count = find ? found.length : total
  const songsIn = find && partial ? "\u00a0" : `${count} ${count === 1 ? "song" : "songs"}`
  const some = find && !partial ? found.length > 0 : total > 0

  return (
    <div className="pb-4">
      <ViewHeader
        title={trail.at(-1)?.name ?? "Folders"}
        count={currentPath && !pending && !songsError ? songsIn : undefined}
        shelf={{ songs: found, onPlay: handlePlaySong }}
        search={currentPath ? { value: find, onChange: setFind, placeholder: "Search this folder..." } : undefined}
        pending={treeLoading || pending || (partial && !asCame)}
        // the buttons stay while another folder's songs are on their way, and wait for them
        onPlay={some ? handlePlayAll : undefined}
        onShuffle={some ? handleShuffleAll : undefined}
        busy={waiting}
        playLabel="Play Folder"
        menu={currentPath ? () => folderTarget(currentPath, recursive) : undefined}
      />

    <div className="flex flex-col md:flex-row md:items-start">
      {/* Folder tree sidebar */}
      <div className="folder-tree w-full flex-shrink-0 max-h-[35vh] flex flex-col md:w-52 lg:w-60 min-[1100px]:!w-72 md:sticky md:top-0 md:max-h-none md:h-[calc(100vh-var(--night-dock,102px)-var(--head-h,0px)-24px)]">
        {currentPath && (
          <label className="flex items-center justify-between gap-2 px-4 pb-2 text-[13px] text-[var(--text-2)] md:pl-8 md:pr-2">
            Include subfolders
            <button
              type="button"
              role="switch"
              aria-checked={recursive}
              aria-label="Include subfolders"
              onClick={() => setRecursive(!recursive)}
              className="switch"
            />
          </label>
        )}
        <div ref={branches} className="flex-1 overflow-y-auto min-h-0 px-1 md:pl-5 md:pr-1 pb-4">
          {treeLoading ? (
            <div className="space-y-1 px-2">
              {Array.from({ length: 8 }, (_, i) => (
                <Skeleton key={i} className="h-8 w-full rounded-md" />
              ))}
            </div>
          ) : (
            <div className="space-y-0.5">
              {tree.map((node) => renderFolderNode(node))}
            </div>
          )}
        </div>
      </div>

      {/* Main content area */}
      <div className="flex-1 min-w-0">
        <div className="px-4">
          {currentPath && (
            <SongTable
              columnContext="folder"
              songs={found}
              loading={pending || partial}
              partial={partial}
              error={songsError}
              onPlay={handlePlaySong}
              {...sorting}
              disableInfiniteScroll
              onRetry={() => setSongsAttempt((n) => n + 1)}
              nothing={find.trim() ? { kind: "search", query: find } : { kind: "folder", inside: !recursive && !!trail.at(-1)?.subfolders?.length }}
              onNothing={() => (find.trim() ? setFind("") : setRecursive(true))}
            />
          )}
        </div>
      </div>
    </div>
    </div>
  )
}
