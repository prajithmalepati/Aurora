import { ViewHeader } from "@/components/layout/ViewHeader"
import { useEffect, useState, useCallback, useMemo, useRef } from "react"
import { folderTops, folderTrail } from "@/lib/folderTops"
import { useSorted, type Order } from "@/lib/useSorted"
import type { FolderNode, Song, FolderTreeResponse, FolderSongsResponse } from "@/types"
import { usePlayerStore } from "@/stores/playerStore"
import { useReveal } from "@/stores/revealStore"
import { api } from "@/lib/api"
import { shuffled } from "@/lib/shuffled"
import { makeFolderPlaylists } from "./makePlaylists"
import { menuProps } from "@/components/menu/menuProps"
import { MoreButton } from "@/components/menu/MoreButton"
import { useMenu } from "@/components/menu/store"
import { ALL_SONGS, folderTarget } from "@/components/menu/targets"
import { SongTable } from "@/components/songs/SongTable"
import { Skeleton } from "@/components/ui/skeleton"
import { Nothing } from "@/components/ui/Nothing"
import { useImportStore } from "@/stores/importStore"
import { ChevronRight, ChevronDown, FolderOpen } from "lucide-react"

/** The order the server gives a folder's songs in. */
const BY_TITLE: Order = { field: "title", order: "asc" }

export function FoldersView() {
  const playSong = usePlayerStore((state) => state.playSong)

  // Folder tree state
  const [tree, setTree] = useState<FolderNode[]>([])
  const [treeLoading, setTreeLoading] = useState(true)
  const [treeError, setTreeError] = useState<string | null>(null)

  // Navigation state
  const [currentPath, setCurrentPath] = useState<string | null>(null)

  // Song listing state
  const [given, setSongs] = useState<Song[]>([])
  const { songs, sorting } = useSorted(given, "folders", BY_TITLE)
  const [songsLoading, setSongsLoading] = useState(false)
  const [songsError, setSongsError] = useState<string | null>(null)
  const [recursive, setRecursive] = useState(true)
  const [songsAttempt, setSongsAttempt] = useState(0)
  /** what has been asked for and has come, or not: the folder, with or without what is below it */
  const [answered, setAnswered] = useState<string | null>(null)
  const asked = currentPath === null ? null : `${recursive}:${currentPath}`
  const pending = songsLoading || answered !== asked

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
      .catch((err) => {
        setTreeError(err.message)
        setTreeLoading(false)
      })
  }, [attempt])

  // Fetch songs when currentPath changes
  useEffect(() => {
    if (!currentPath) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- clear stale songs when the path is cleared
      setSongs([])
      return
    }
    setSongsLoading(true)
    setSongsError(null)
    let stale = false
    const params = new URLSearchParams({ path: currentPath, limit: ALL_SONGS })
    if (recursive) params.set("recursive", "true")
    api
      .get<FolderSongsResponse>(`/folders/songs?${params.toString()}`)
      .then((res) => {
        if (stale) return
        setSongs(res.data)
        setSongsLoading(false)
        setAnswered(`${recursive}:${currentPath}`)
      })
      .catch((err) => {
        if (stale) return
        // the songs of the folder before are not this one's
        setSongs([])
        setSongsError(err.message)
        setSongsLoading(false)
        setAnswered(`${recursive}:${currentPath}`)
      })
    return () => {
      stale = true
    }
  }, [currentPath, recursive, songsAttempt])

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
  const shown = useRef({ currentPath, recursive })
  useEffect(() => {
    shown.current = { currentPath, recursive }
  }, [currentPath, recursive])
  useEffect(() => {
    if (!revision) return
    readTree().then(setTree, () => {})
    const { currentPath: path, recursive } = shown.current
    if (!path) return
    const params = new URLSearchParams({ path, limit: ALL_SONGS })
    if (recursive) params.set("recursive", "true")
    api.get<FolderSongsResponse>(`/folders/songs?${params}`).then((res) => {
      if (shown.current.currentPath === path && shown.current.recursive === recursive) setSongs(res.data)
    }, () => {})
  }, [revision])

  const play = useCallback(
    (song: Song, list: Song[]) =>
      playSong(song, list, null, undefined, currentPath ? { kind: "folder", path: currentPath } : undefined),
    [playSong, currentPath],
  )

  const handlePlaySong = useCallback((song: Song) => play(song, songs), [play, songs])

  const handlePlayAll = useCallback(() => {
    if (pending || songs.length === 0) return
    play(songs[0], songs)
  }, [pending, songs, play])

  const handleShuffleAll = useCallback(() => {
    if (pending || songs.length === 0) return
    const mixed = shuffled(songs)
    play(mixed[0], mixed)
  }, [pending, songs, play])

  // "Show in list" may ask for a song that is in a folder below
  useEffect(() => useReveal.subscribe(({ reveal }) => void (reveal && setRecursive(true))), [])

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

  return (
    <div className="pb-4">
      <ViewHeader
        title={trail.at(-1)?.name ?? "Folders"}
        count={currentPath && !pending ? `${songs.length} ${songs.length === 1 ? "song" : "songs"}` : undefined}
        shelf={{ songs, onPlay: handlePlaySong }}
        pending={treeLoading || pending}
        // the buttons stay while another folder's songs are on their way, and wait for them
        onPlay={songs.length ? handlePlayAll : undefined}
        onShuffle={songs.length ? handleShuffleAll : undefined}
        playLabel="Play Folder"
        menu={currentPath ? () => folderTarget(currentPath, recursive) : undefined}
      />

    <div className="flex flex-col md:flex-row md:items-start">
      {/* Folder tree sidebar */}
      <div className="folder-tree w-full flex-shrink-0 max-h-[35vh] flex flex-col md:w-52 lg:w-60 min-[1100px]:!w-72 md:sticky md:top-0 md:max-h-none md:h-[calc(100vh-var(--night-dock,102px)-var(--head-h,0px)-24px)]">
        {currentPath && (
          <nav aria-label="Folder path" className="shelf-line flex flex-wrap items-center gap-1.5 px-4 pb-2 text-[13px] md:pl-8 md:pr-1">
            {trail.map((node, i) => (
              <span key={node.path} className="flex items-center gap-1.5">
                {i > 0 && <span className="text-[var(--text-3)]">/</span>}
                {i === trail.length - 1 ? (
                  <span className="font-medium text-[var(--text)]">{node.name}</span>
                ) : (
                  <button onClick={() => setCurrentPath(node.path)} className="text-[var(--text-2)] hover:text-[var(--text)] transition-colors duration-150">
                    {node.name}
                  </button>
                )}
              </span>
            ))}
          </nav>
        )}
        <div className="flex-1 overflow-y-auto min-h-0 px-1 md:pl-5 md:pr-1 pb-4">
          {treeLoading ? (
            <div className="space-y-1 px-2">
              {[...Array(8)].map((_, i) => (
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
              songs={songs}
              loading={songsLoading}
              error={songsError}
              onPlay={handlePlaySong}
              {...sorting}
              disableInfiniteScroll
              onRetry={() => setSongsAttempt((n) => n + 1)}
              nothing={{ kind: "folder", inside: !recursive && !!trail.at(-1)?.subfolders?.length }}
              onNothing={() => setRecursive(true)}
              tools={
                <>
                  <span className="flex items-center gap-2 text-[13px] text-[var(--text-2)]">
                    <button
                      type="button"
                      role="switch"
                      aria-checked={recursive}
                      aria-label="Subfolders"
                      onClick={() => setRecursive(!recursive)}
                      className="switch"
                    />
                    Subfolders
                  </span>
                  <button type="button" onClick={() => void makeFolderPlaylists(currentPath)} className="btn-sec btn-sm">
                    Make playlists
                  </button>
                </>
              }
            />
          )}
        </div>
      </div>
    </div>
    </div>
  )
}
