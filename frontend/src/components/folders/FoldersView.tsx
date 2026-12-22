import { ViewHeader } from "@/components/layout/ViewHeader"
import { useEffect, useState, useCallback, useMemo, useRef } from "react"
import type { FolderNode, Song, FolderTreeResponse, FolderSongsResponse } from "@/types"
import { usePlayerStore } from "@/stores/playerStore"
import { api } from "@/lib/api"
import { makeFolderPlaylists } from "./makePlaylists"
import { menuProps } from "@/components/menu/menuProps"
import { MoreButton } from "@/components/menu/MoreButton"
import { useMenu } from "@/components/menu/store"
import { folderTarget } from "@/components/menu/targets"
import { SongTable } from "@/components/songs/SongTable"
import { Skeleton } from "@/components/ui/skeleton"
import { ChevronRight, ChevronDown, FolderOpen, Home } from "lucide-react"

export function FoldersView() {
  const playSong = usePlayerStore((state) => state.playSong)

  // Folder tree state
  const [tree, setTree] = useState<FolderNode[]>([])
  const [treeLoading, setTreeLoading] = useState(true)
  const [treeError, setTreeError] = useState<string | null>(null)

  // Navigation state
  const [currentPath, setCurrentPath] = useState<string | null>(null)

  // Song listing state
  const [songs, setSongs] = useState<Song[]>([])
  const [songsLoading, setSongsLoading] = useState(false)
  const [songsError, setSongsError] = useState<string | null>(null)
  const [recursive, setRecursive] = useState(true)

  // Tree expansion state
  const [expandedPaths, setExpandedPaths] = useState<Set<string>>(new Set())

  // Fetch folder tree on mount, auto-select first leaf folder
  useEffect(() => {
    api.get<FolderTreeResponse>("/folders")
      .then((res) => {
        const folders = res.data.folders
        setTree(folders)
        setTreeLoading(false)
        // Auto-select first leaf folder so the page isn't blank
        const findFirstLeaf = (nodes: FolderNode[]): FolderNode | null => {
          for (const node of nodes) {
            if (!node.subfolders || node.subfolders.length === 0) return node
            const child = findFirstLeaf(node.subfolders)
            if (child) return child
          }
          return null
        }
        const firstLeaf = findFirstLeaf(folders)
        if (firstLeaf) {
          // unless the menu has sent the page somewhere already
          setCurrentPath((path) => path ?? firstLeaf.path)
          // Also expand parents so the selected node is visible
          const expandParents = (nodes: FolderNode[], target: string, chain: string[]): boolean => {
            for (const node of nodes) {
              if (node.path === target) return true
              if (node.subfolders && expandParents(node.subfolders, target, [...chain, node.path])) {
                setExpandedPaths(prev => {
                  const next = new Set(prev)
                  for (const p of chain) next.add(p)
                  next.add(node.path)
                  return next
                })
                return true
              }
            }
            return false
          }
          expandParents(folders, firstLeaf.path, [])
        }
      })
      .catch((err) => {
        setTreeError(err.message)
        setTreeLoading(false)
      })
  }, [])

  // Fetch songs when currentPath changes
  useEffect(() => {
    if (!currentPath) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- clear stale songs when the path is cleared
      setSongs([])
      return
    }
    setSongsLoading(true)
    setSongsError(null)
    const params = new URLSearchParams({ path: currentPath, limit: "500" })
    if (recursive) params.set("recursive", "true")
    api
      .get<FolderSongsResponse>(`/folders/songs?${params.toString()}`)
      .then((res) => {
        setSongs(res.data)
        setSongsLoading(false)
      })
      .catch((err) => {
        setSongsError(err.message)
        setSongsLoading(false)
      })
  }, [currentPath, recursive])

  const visit = useMenu((s) => s.visit)
  useEffect(() => {
    if (!visit || !("folder" in visit)) return
    useMenu.setState({ visit: null })
    const parts = visit.folder.split("/").filter(Boolean)
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the menu asked for this folder
    setCurrentPath(visit.folder)
    setExpandedPaths((prev) => new Set([...prev, ...parts.map((_, i) => `/${parts.slice(0, i + 1).join("/")}`)]))
  }, [visit])

  // after the menu changed songs, read again what is shown, where it stands
  const revision = useMenu((s) => s.revision)
  const shown = useRef({ currentPath, recursive })
  useEffect(() => {
    shown.current = { currentPath, recursive }
  }, [currentPath, recursive])
  useEffect(() => {
    if (!revision) return
    api.get<FolderTreeResponse>("/folders").then((res) => setTree(res.data.folders), () => {})
    const { currentPath: path, recursive } = shown.current
    if (!path) return
    const params = new URLSearchParams({ path, limit: "500" })
    if (recursive) params.set("recursive", "true")
    api.get<FolderSongsResponse>(`/folders/songs?${params}`).then((res) => {
      if (shown.current.currentPath === path) setSongs(res.data)
    }, () => {})
  }, [revision])

  // Build breadcrumbs from current path
  const breadcrumbs = useMemo(() => {
    if (!currentPath) return []
    const parts = currentPath.split("/").filter(Boolean)
    const crumbs: { name: string; path: string }[] = []
    let accumulated = ""
    for (const part of parts) {
      accumulated += "/" + part
      crumbs.push({ name: part, path: accumulated })
    }
    return crumbs
  }, [currentPath])

  const handlePlaySong = useCallback(
    (song: Song) => {
      playSong(song, songs)
    },
    [playSong, songs]
  )

  const handlePlayAll = useCallback(() => {
    if (songs.length === 0) return
    playSong(songs[0], songs)
  }, [songs, playSong])

  const handleShuffleAll = useCallback(() => {
    if (songs.length === 0) return
    const shuffled = [...songs].sort(() => Math.random() - 0.5)
    playSong(shuffled[0], shuffled)
  }, [songs, playSong])

  // Navigate to a folder
  const navigateToFolder = (path: string) => {
    setCurrentPath(path)
  }

  // Navigate via breadcrumb
  const navigateBreadcrumb = (index: number) => {
    const crumbs = currentPath
      ? currentPath.split("/").filter(Boolean)
      : []
    if (index < crumbs.length) {
      const newPath = "/" + crumbs.slice(0, index + 1).join("/")
      setCurrentPath(newPath)
    }
  }

  // Go back to tree root
  const goToRoot = () => {
    setCurrentPath(null)
  }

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
            navigateToFolder(node.path)
          }}
          className={`group relative w-full flex items-center gap-2 px-3 py-[6px] rounded-md text-left text-[var(--text-2)] hover:text-[var(--text)] transition-colors duration-150 ${
            currentPath === node.path
              ? "text-[var(--text)] bg-white/[0.05]"
              : ""
          }`}
          style={{ paddingLeft: `${12 + depth * 16}px` }}
        >
          <span
            className="absolute inset-0 rounded-md opacity-0 group-hover:opacity-100 transition-opacity duration-150 pointer-events-none"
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

  return (
    <div className="pb-4">
      <ViewHeader
        above={
          currentPath ? (
            <div className="flex items-center gap-1.5 mb-2 text-[13px] flex-wrap">
                <button
                  onClick={goToRoot}
                  className="flex items-center gap-1 text-[var(--text-2)] hover:text-[var(--text)] transition-colors duration-150"
                >
                  <Home className="h-3.5 w-3.5" strokeWidth={1.5} />
                </button>
                {breadcrumbs.map((crumb, i) => (
                  <span key={crumb.path} className="flex items-center gap-1.5">
                    <span className="text-[var(--text-3)]">/</span>
                    {i === breadcrumbs.length - 1 ? (
                      <span className="font-medium text-[var(--text)]">
                        {crumb.name}
                      </span>
                    ) : (
                      <button
                        onClick={() => navigateBreadcrumb(i)}
                        className="text-[var(--text-2)] hover:text-[var(--text)] transition-colors duration-150"
                      >
                        {crumb.name}
                      </button>
                    )}
                  </span>
                ))}
              </div>
          ) : undefined
        }
        title={
          currentPath
            ? breadcrumbs.length > 0
              ? breadcrumbs[breadcrumbs.length - 1].name
              : currentPath.split("/").filter(Boolean).pop() || "Folder"
            : "Folders"
        }
        count={currentPath && !songsLoading ? `${songs.length} ${songs.length === 1 ? "song" : "songs"}` : undefined}
        onPlay={currentPath ? handlePlayAll : undefined}
        onShuffle={currentPath ? handleShuffleAll : undefined}
        playLabel="Play Folder"
        menu={currentPath ? () => folderTarget(currentPath) : undefined}
        disabled={songs.length === 0}
        actions={
          currentPath ? (
            <>
            <button type="button" onClick={() => void makeFolderPlaylists(currentPath)} className="btn-sec">
              Make playlists
            </button>
            <span className="flex items-center gap-2 px-2 text-[13px] text-[var(--text-2)]">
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
            </>
          ) : undefined
        }
      />

    <div className="flex flex-col lg:flex-row lg:items-start">
      {/* Folder tree sidebar */}
      <div className="w-full lg:w-64 flex-shrink-0 max-h-[35vh] flex flex-col lg:sticky lg:top-0 lg:max-h-none lg:h-[calc(100vh-var(--night-dock,102px))]">
        <div className="flex-1 overflow-y-auto min-h-0 px-1 md:px-5 pb-4">
          {treeLoading ? (
            <div className="space-y-1 px-2">
              {[...Array(8)].map((_, i) => (
                <Skeleton key={i} className="h-8 w-full rounded-md" />
              ))}
            </div>
          ) : treeError ? (
            <div className="px-3 py-6 text-center">
              <p className="text-[13px] text-[var(--danger)]">
                Failed to load folders
              </p>
            </div>
          ) : tree.length === 0 ? (
            <div className="px-3 py-8 text-center">
              <p className="text-[13px] text-[var(--text-3)]">
                No songs in library
              </p>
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
          {currentPath ? (
            <>
              {/* Song table */}
              <SongTable
              columnContext="folder"
                songs={songs}
                loading={songsLoading}
                error={songsError}
                onPlay={handlePlaySong}
                disableInfiniteScroll
              />
            </>
          ) : (
            <>
              {/* Empty state - no folder selected */}
              <div className="flex flex-col items-center justify-center min-h-[60vh] gap-4">
                <div
                  className="w-16 h-16 rounded-2xl flex items-center justify-center"
                  style={{ background: "var(--fill-soft)" }}
                >
                  <FolderOpen
                    className="h-8 w-8 text-[var(--text-3)]"
                    strokeWidth={1.5}
                  />
                </div>
                <p className="sec-title text-[var(--text)]">
                  Browse by Folder
                </p>
                <p className="text-[13px] text-[var(--text-2)] max-w-xs text-center leading-relaxed">
                  Select a folder from the tree to view its songs. Your music is organized by file system folders.
                </p>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
    </div>
  )
}
