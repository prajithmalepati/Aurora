type View =
  | { kind: "all-songs" }
  | { kind: "recently-added" }
  | { kind: "history" }
  | { kind: "filter" }
  | { kind: "playlist"; playlistId: number }
  | { kind: "smart-playlist"; playlistId: number }
  | { kind: "albums" }
  | { kind: "youtube" }
  | { kind: "folders" }
  | { kind: "settings" }
import { usePlaylistStore } from "@/stores/playlistStore"
import { useTagStore } from "@/stores/tagStore"
import { useFilterStore } from "@/stores/filterStore"
import { chooseSmartPlaylist, showCovers } from "@/mix/showCovers"
import { useUpdateStore } from "@/stores/updateStore"
import { useAddonStore } from "@/stores/addonStore"
import { useYouTubeSource } from "@/stores/youtubeStore"
import { useServerStore } from "@/stores/serverStore"
import { useSongStore } from "@/stores/songStore"
import { useSmartPlaylistStore } from "@/stores/smartPlaylistStore"
import { PlaylistItem } from "@/components/playlists/PlaylistItem"
import { CreatePlaylistDialog } from "@/components/playlists/CreatePlaylistDialog"
import { MoveInWindow } from "@/components/settings/MoveInWindow"
import { StarterSmartPlaylistsButton } from "@/components/smart-playlists/StarterSmartPlaylistsButton"
import { SmartPlaylistItem } from "@/components/smart-playlists/SmartPlaylistItem"
import { ImportStatus } from "@/components/scanner/ImportStatus"
import { entry, scrollToShow } from "./sidebarEntry"
import { menuProps } from "@/components/menu/menuProps"
import { MoreButton } from "@/components/menu/MoreButton"
import { tagTarget } from "@/components/menu/targets"

import { Skeleton } from "@/components/ui/skeleton"
import { Wordmark } from "@/components/ui/Wordmark"
import { useEffect, useRef, useState } from "react"
import { Library, SlidersHorizontal, Plus, Settings, FolderOpen, Disc3, Clock, Cloud, SquarePlay, History, Server, Hash } from "lucide-react"

interface SidebarProps {
  currentView: View
  onViewChange: (view: View) => void
}

export function Sidebar({ currentView, onViewChange }: SidebarProps) {
  const [createDialogOpen, setCreateDialogOpen] = useState(false)
  const [moveInOpen, setMoveInOpen] = useState(false)
  const playlists = usePlaylistStore((state) => state.playlists)
  const playlistsLoading = usePlaylistStore((state) => state.loading)
  const playlistsError = usePlaylistStore((state) => state.error)
  const tags = useTagStore((state) => state.tags)
  const tagsLoading = useTagStore((state) => state.loading)
  const tagsError = useTagStore((state) => state.error)
  const setQuery = useFilterStore((state) => state.setQuery)
  const setIsQuickTagView = useFilterStore((state) => state.setIsQuickTagView)
  const isQuickTagView = useFilterStore((state) => state.isQuickTagView)
  const filterQuery = useFilterStore((state) => state.query)
  const updateStatus = useUpdateStore((state) => state.status)
  const showUpdateDot = updateStatus === "available" || updateStatus === "downloading" || updateStatus === "installed"
  const addons = useAddonStore((state) => state.addons)
  const setSourceFilter = useSongStore((state) => state.setSourceFilter)
  const sourceFilter = useSongStore((state) => state.sourceFilter)
  const leaveSettings = useSongStore((state) => state.leaveSettings)
  // what comes with Aurora has a page of its own
  const enabledAddons = addons.filter((a) => a.enabled && !a.built_in)
  const youtube = useYouTubeSource()
  const servers = useServerStore((state) => state.servers)
  const smartPlaylists = useSmartPlaylistStore((state) => state.smartPlaylists)
  const smartListReady = useSmartPlaylistStore((state) => state.listReady === "ready")

  const newSmartPlaylist = (
    <button
      onClick={() => {
        chooseSmartPlaylist()
        onViewChange({ kind: "filter" })
      }}
      className="btn-quiet btn-icon !h-7 !w-7"
      aria-label="New smart playlist"
      title="New smart playlist"
    >
      <Plus className="h-4 w-4" />
    </button>
  )

  const handleTagClick = (tagName: string) => {
    const term = `"${tagName}"`
    setQuery(term)
    setIsQuickTagView(true)
    // Don't call executeFilter() here — QueryBuilder's debounced useEffect
    // watches `query` and fires executeFilter after 280ms. Calling it here
    // AND in the effect causes a double-refresh.
    onViewChange({ kind: "filter" })
  }

  const isActive = (view: View) => {
    if (view.kind === "playlist" && currentView.kind === "playlist") {
      return currentView.playlistId === view.playlistId
    }
    if (view.kind === "smart-playlist" && currentView.kind === "smart-playlist") {
      return currentView.playlistId === view.playlistId
    }
    return currentView.kind === view.kind
  }
  // the add-ons and the user's servers: each shows its own songs in All Songs
  const sources = [
    ...enabledAddons.map((a) => ({ id: `addon:${a.id}`, name: a.name ?? a.id, Icon: Cloud })),
    ...servers.map((s) => ({ id: `server:${s.id}`, name: s.name, Icon: Server })),
  ]
  const sourceShown = currentView.kind === "all-songs" && sources.some((s) => sourceFilter === s.id)

  // a playlist or tag chosen out of sight is brought into it, without moving anything but this list
  const lists = useRef<HTMLDivElement>(null)
  const chosen = "playlistId" in currentView ? `${currentView.kind}:${currentView.playlistId}` : currentView.kind
  useEffect(() => {
    const box = lists.current
    const item = box?.querySelector('[aria-current="page"]')
    if (box && item) box.scrollTop += scrollToShow(box.getBoundingClientRect(), item.getBoundingClientRect())
  }, [chosen, filterQuery, playlistsLoading, smartListReady, tagsLoading])

  return (
    <>
      <aside className="side-bar w-60 h-full flex flex-col">
        <div className="px-6 pt-6 pb-5">
          <button
            onClick={() => onViewChange({ kind: "all-songs" })}
            className="cursor-pointer text-[22px] font-[680] tracking-[-0.03em] text-[var(--text)]"
          >
            <Wordmark />
          </button>
        </div>

        {/* Primary nav */}
        <nav className="px-3 space-y-0.5">
          <NavItem
            icon={<Library className="h-4 w-4" strokeWidth={1.5} />}
            label="All Songs"
            active={isActive({ kind: "all-songs" }) && !sourceShown}
            onClick={() => onViewChange({ kind: "all-songs" })}
          />
          <NavItem
            icon={<Clock className="h-4 w-4" strokeWidth={1.5} />}
            label="Recently Added"
            active={isActive({ kind: "recently-added" })}
            onClick={() => onViewChange({ kind: "recently-added" })}
          />
          <NavItem
            icon={<History className="h-4 w-4" strokeWidth={1.5} />}
            label="History"
            active={isActive({ kind: "history" })}
            onClick={() => onViewChange({ kind: "history" })}
          />
          <NavItem
            icon={<FolderOpen className="h-4 w-4" strokeWidth={1.5} />}
            label="Folders"
            active={isActive({ kind: "folders" })}
            onClick={() => onViewChange({ kind: "folders" })}
          />
          <NavItem
            icon={<SlidersHorizontal className="h-4 w-4" strokeWidth={1.5} />}
            label="Mix"
            isTab
            active={isActive({ kind: "filter" }) && !isQuickTagView}
            onClick={() => {
              showCovers()
              onViewChange({ kind: "filter" })
            }}
          />
          <NavItem
            icon={<Disc3 className="h-4 w-4" strokeWidth={1.5} />}
            label="Albums"
            active={isActive({ kind: "albums" })}
            onClick={() => onViewChange({ kind: "albums" })}
          />
          {youtube && (
            <NavItem
              icon={<SquarePlay className="h-4 w-4" strokeWidth={1.5} />}
              label="YouTube"
              active={isActive({ kind: "youtube" })}
              onClick={() => onViewChange({ kind: "youtube" })}
            />
          )}
        </nav>

        {/* Online section — visible only with an enabled add-on or a server */}
        {sources.length > 0 && (
          <>
            <div className="px-3 pt-5 space-y-0.5">
              <SectionHead label="Online" className="px-3" />
              {sources.map(({ id, name, Icon }) => (
                <NavItem
                  key={id}
                  icon={<Icon className="h-4 w-4" strokeWidth={1.5} />}
                  label={name}
                  active={currentView.kind === "all-songs" && sourceFilter === id}
                  onClick={() => {
                    setSourceFilter(id)
                    onViewChange({ kind: "all-songs" })
                  }}
                />
              ))}
            </div>
          </>
        )}

        {/* Scrollable middle: Playlists + Tags */}
        <div ref={lists} data-playlists="" className="side-lists flex-1 overflow-y-auto min-h-0 flex flex-col gap-4 pt-5">
          <div>
          <SectionHead label="Playlists" count={playlists.length} className="px-6">
            <button
              onClick={() => setCreateDialogOpen(true)}
              className="btn-quiet btn-icon !h-7 !w-7"
              aria-label="New playlist"
              title="New playlist"
            >
              <Plus className="h-4 w-4" />
            </button>
          </SectionHead>

          <div className="px-3 pb-1">
            {playlistsLoading ? (
              <div className="space-y-1 px-1 py-1">
                {Array.from({ length: 4 }, (_, i) => (
                  <Skeleton key={i} className="h-8 w-full rounded-md" />
                ))}
              </div>
            ) : playlistsError ? (
              <div className="px-3 py-3 text-center">
                <p className="text-[13px] text-[var(--danger)]">
                  Failed to load playlists
                </p>
              </div>
            ) : (
              <div className="space-y-0.5">
                {playlists.map((playlist) => (
                  <PlaylistItem
                    key={playlist.id}
                    playlist={playlist}
                    isActive={isActive({ kind: "playlist", playlistId: playlist.id })}
                    onSelect={(playlistId) => onViewChange({ kind: "playlist", playlistId })}
                  />
                ))}
              </div>
            )}
          </div>
          </div>

          {smartListReady && smartPlaylists.length === 0 && (
            <SectionHead label="Smart playlists" title={SMART_PLAYLISTS} count={0} className="px-6">
              <StarterSmartPlaylistsButton compact />
              {newSmartPlaylist}
            </SectionHead>
          )}

          {smartPlaylists.length > 0 && (
            <div>
              <SectionHead label="Smart playlists" title={SMART_PLAYLISTS} count={smartPlaylists.length} className="px-6">
                {newSmartPlaylist}
              </SectionHead>
              <div className="px-3 pb-1">
                <div className="space-y-0.5">
                  {smartPlaylists.map((sp) => (
                    <SmartPlaylistItem
                      key={sp.id}
                      sp={sp}
                      isActive={isActive({ kind: "smart-playlist", playlistId: sp.id })}
                      onSelect={() => onViewChange({ kind: "smart-playlist", playlistId: sp.id })}
                    />
                  ))}
                </div>
              </div>
            </div>
          )}

          {(tags.length > 0 || tagsError) && (
          <div>
          <SectionHead label="Tags" count={tags.length} className="px-6" />

          <div className="px-3 pb-2">
            {tagsLoading ? (
              <div className="space-y-1 px-1 py-1">
                {Array.from({ length: 3 }, (_, i) => (
                  <Skeleton key={i} className="h-7 w-full rounded-md" />
                ))}
              </div>
            ) : tagsError ? (
              <div className="px-3 py-3 text-center">
                <p className="text-[13px] text-[var(--danger)]">
                  Failed to load tags
                </p>
              </div>
            ) : (
              <div className="space-y-0.5">
                {tags.map((tag) => (
                  <TagSidebarItem
                    key={tag.id}
                    name={tag.name}
                    count={tag.song_count}
                    active={isQuickTagView && currentView.kind === "filter" && filterQuery === `"${tag.name}"`}
                    onClick={() => handleTagClick(tag.name)}
                  />
                ))}
              </div>
            )}
          </div>
          </div>
          )}
        </div>

        <ImportStatus />

        {/* Footer actions */}
        <div className="side-foot px-3 pb-4 pt-2 space-y-0.5 shrink-0">
          <FooterAction
            icon={<Settings className="h-4 w-4" strokeWidth={1.5} />}
            label="Settings"
            active={currentView.kind === "settings"}
            onClick={() => (currentView.kind === "settings" ? leaveSettings() : onViewChange({ kind: "settings" }))}
            suffix={
              showUpdateDot ? (
                <span
                  className="w-1.5 h-1.5 rounded-full flex-shrink-0 bg-[var(--night-lit)]"
                  aria-label="Update available"
                  title="Update available"
                />
              ) : undefined
            }
          />
        </div>
      </aside>

      <CreatePlaylistDialog
        open={createDialogOpen}
        onOpenChange={setCreateDialogOpen}
        onElsewhere={() => {
          setCreateDialogOpen(false)
          setMoveInOpen(true)
        }}
      />
      {moveInOpen && <MoveInWindow onClose={() => setMoveInOpen(false)} />}

    </>
  )
}

const SMART_PLAYLISTS = "Fill themselves by a rule, such as added this month"

function SectionHead({ label, title, count, className, children }: {
  label: string
  /** said over the name */
  title?: string
  count?: number
  className?: string
  children?: React.ReactNode
}) {
  return (
    <div className={`flex h-8 flex-none items-center gap-2 ${className ?? ""}`}>
      <span title={title} className="text-[13px] font-semibold text-[var(--text-2)]">{label}</span>
      {count !== undefined && <span className="text-[13px] tabular-nums text-[var(--text-3)]">{count}</span>}
      {children && <span className="-mr-3 ml-auto flex">{children}</span>}
    </div>
  )
}

interface NavItemProps {
  icon: React.ReactNode
  label: string
  active: boolean
  onClick: () => void
  /** also a place of the phone's bottom bar */
  isTab?: boolean
}

function NavItem({ icon, label, active, onClick, isTab }: NavItemProps) {
  return (
    <button data-tab={isTab || undefined} onClick={onClick} aria-current={active ? "page" : undefined} className={`h-9 gap-3 ${entry(active)}`}>
      {icon}
      <span className="truncate">{label}</span>
    </button>
  )
}

interface FooterActionProps {
  icon: React.ReactNode
  label: string
  active?: boolean
  onClick: () => void
  suffix?: React.ReactNode
}

function FooterAction({ icon, label, active = false, onClick, suffix }: FooterActionProps) {
  return (
    <button onClick={onClick} aria-current={active ? "page" : undefined} className={`h-9 gap-3 ${entry(active)}`}>
      {icon}
      <span>{label}</span>
      {suffix && <span className="ml-auto">{suffix}</span>}
    </button>
  )
}

interface TagSidebarItemProps {
  name: string
  count: number
  active?: boolean
  onClick: () => void
}

function TagSidebarItem({ name, count, active = false, onClick }: TagSidebarItemProps) {
  return (
    <div className="has-more relative" {...menuProps(() => tagTarget(name))}>
      <button onClick={onClick} aria-current={active ? "page" : undefined} className={`h-8 gap-3 ${entry(active)}`}>
        <Hash className="h-4 w-4 flex-none" strokeWidth={1.5} aria-hidden="true" />
        <span className="flex-1 min-w-0 truncate">{name}</span>
        <span className={`more-under text-[13px] tabular-nums ${active ? "" : "text-[var(--text-3)]"}`}>{count}</span>
      </button>
      <MoreButton target={() => tagTarget(name)} label={`More for ${name}`} className="absolute right-1 top-0.5" />
    </div>
  )
}
