type View =
  | { kind: "all-songs" }
  | { kind: "recently-added" }
  | { kind: "history" }
  | { kind: "filter" }
  | { kind: "playlist"; playlistId: number }
  | { kind: "smart-playlist"; playlistId: number }
  | { kind: "albums" }
  | { kind: "folders" }
  | { kind: "settings" }
  | { kind: "about" }
import { usePlaylistStore } from "@/stores/playlistStore"
import { useTagStore } from "@/stores/tagStore"
import { useFilterStore } from "@/stores/filterStore"
import { showCovers } from "@/mix/showCovers"
import { useUpdateStore } from "@/stores/updateStore"
import { useAddonStore } from "@/stores/addonStore"
import { useSongStore } from "@/stores/songStore"
import { useSmartPlaylistStore } from "@/stores/smartPlaylistStore"
import { PlaylistItem } from "@/components/playlists/PlaylistItem"
import { CreatePlaylistDialog } from "@/components/playlists/CreatePlaylistDialog"
import { StarterSmartPlaylistsButton } from "@/components/smart-playlists/StarterSmartPlaylistsButton"
import { SmartPlaylistItem } from "@/components/smart-playlists/SmartPlaylistItem"
import { SaveSmartPlaylistDialog } from "@/components/smart-playlists/SaveSmartPlaylistDialog"
import { ImportStatus } from "@/components/scanner/ImportStatus"

import { Skeleton } from "@/components/ui/skeleton"
import { useState } from "react"
import { Library, SlidersHorizontal, Plus, Settings, FolderOpen, Info, Disc3, Clock, Cloud, History } from "lucide-react"

interface SidebarProps {
  currentView: View
  onViewChange: (view: View) => void
}

export function Sidebar({ currentView, onViewChange }: SidebarProps) {
  const [createDialogOpen, setCreateDialogOpen] = useState(false)
  const playlists = usePlaylistStore((state) => state.playlists)
  const playlistsLoading = usePlaylistStore((state) => state.loading)
  const playlistsError = usePlaylistStore((state) => state.error)
  const tags = useTagStore((state) => state.tags)
  const tagsLoading = useTagStore((state) => state.loading)
  const tagsError = useTagStore((state) => state.error)
  const setQuery = useFilterStore((state) => state.setQuery)
  const setIsQuickTagView = useFilterStore((state) => state.setIsQuickTagView)
  const setTyping = useFilterStore((state) => state.setTyping)
  const isQuickTagView = useFilterStore((state) => state.isQuickTagView)
  const filterQuery = useFilterStore((state) => state.query)
  const updateStatus = useUpdateStore((state) => state.status)
  const showUpdateDot = updateStatus === "available" || updateStatus === "downloading" || updateStatus === "installed"
  const addons = useAddonStore((state) => state.addons)
  const setSourceFilter = useSongStore((state) => state.setSourceFilter)
  const sourceFilter = useSongStore((state) => state.sourceFilter)
  const enabledAddons = addons.filter((a) => a.enabled)
  const smartPlaylists = useSmartPlaylistStore((state) => state.smartPlaylists)
  const smartListReady = useSmartPlaylistStore((state) => state.listReady === "ready")
  const beginEditing = useSmartPlaylistStore((s) => s.beginEditing)

  const [renameDialogOpen, setRenameDialogOpen] = useState(false)

  const handleSmartEditInMix = (sp: typeof smartPlaylists[number]) => {
    setQuery(sp.query)
    setIsQuickTagView(false)
    beginEditing(sp)
    setTyping(true)
    onViewChange({ kind: "filter" })
  }

  const handleSmartRename = (sp: typeof smartPlaylists[number]) => {
    beginEditing(sp)
    setRenameDialogOpen(true)
  }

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

  return (
    <>
      <aside className="w-60 h-full flex flex-col">
        <div className="px-6 pt-6 pb-5">
          <button
            onClick={() => onViewChange({ kind: "all-songs" })}
            className="cursor-pointer text-[20px] font-[680] tracking-[-0.03em] text-[var(--text)]"
          >
            Aurora
          </button>
        </div>

        {/* Primary nav */}
        <nav className="px-3 space-y-0.5">
          <NavItem
            icon={<Library className="h-4 w-4" strokeWidth={1.5} />}
            label="All Songs"
            active={isActive({ kind: "all-songs" })}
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
            icon={<SlidersHorizontal className="h-4 w-4" strokeWidth={1.5} />}
            label="Mix"
            active={isActive({ kind: "filter" }) && !isQuickTagView}
            onClick={() => {
              showCovers()
              onViewChange({ kind: "filter" })
            }}
          />
          <NavItem
            icon={<FolderOpen className="h-4 w-4" strokeWidth={1.5} />}
            label="Folders"
            active={isActive({ kind: "folders" })}
            onClick={() => onViewChange({ kind: "folders" })}
          />
          <NavItem
            icon={<Disc3 className="h-4 w-4" strokeWidth={1.5} />}
            label="Albums"
            active={isActive({ kind: "albums" })}
            onClick={() => onViewChange({ kind: "albums" })}
          />
        </nav>

        {/* Online section — visible only when ≥1 addon is enabled */}
        {enabledAddons.length > 0 && (
          <>
            <div className="px-3 pt-5 space-y-0.5">
              <SectionHead label="Online" className="px-3" />
              {enabledAddons.map((addon) => (
                <NavItem
                  key={addon.id}
                  icon={<Cloud className="h-4 w-4" strokeWidth={1.5} />}
                  label={addon.name ?? addon.id}
                  active={currentView.kind === "all-songs" && sourceFilter === `addon:${addon.id}`}
                  onClick={() => {
                    setSourceFilter(`addon:${addon.id}`)
                    onViewChange({ kind: "all-songs" })
                  }}
                />
              ))}
            </div>
          </>
        )}

        {/* Scrollable middle: Playlists + Tags */}
        <div className="flex-1 overflow-y-auto min-h-0 flex flex-col gap-4 pt-5">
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
                {[...Array(4)].map((_, i) => (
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
            <SectionHead label="Smart playlists" count={0} className="px-6">
              <StarterSmartPlaylistsButton compact />
            </SectionHead>
          )}

          {smartPlaylists.length > 0 && (
            <div>
              <SectionHead label="Smart playlists" count={smartPlaylists.length} className="px-6" />
              <div className="px-3 pb-1">
                <div className="space-y-0.5">
                  {smartPlaylists.map((sp) => (
                    <SmartPlaylistItem
                      key={sp.id}
                      sp={sp}
                      isActive={isActive({ kind: "smart-playlist", playlistId: sp.id })}
                      onSelect={() => onViewChange({ kind: "smart-playlist", playlistId: sp.id })}
                      onEditInMix={handleSmartEditInMix}
                      onRename={handleSmartRename}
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
                {[...Array(3)].map((_, i) => (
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
        <div className="px-3 pb-4 pt-2 space-y-0.5 shrink-0">
          <FooterAction
            icon={<Settings className="h-4 w-4" strokeWidth={1.5} />}
            label="Settings"
            active={currentView.kind === "settings"}
            onClick={() => onViewChange({ kind: "settings" })}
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
          <FooterAction
            icon={<Info className="h-4 w-4" strokeWidth={1.5} />}
            label="About"
            active={currentView.kind === "about"}
            onClick={() => onViewChange({ kind: "about" })}
          />
        </div>
      </aside>

      <CreatePlaylistDialog
        open={createDialogOpen}
        onOpenChange={setCreateDialogOpen}
      />

      {/* Rename smart playlist dialog — reuses SaveSmartPlaylistDialog in edit mode */}
      <SaveSmartPlaylistDialog
        open={renameDialogOpen}
        onOpenChange={(open) => {
          setRenameDialogOpen(open)
          if (!open) useSmartPlaylistStore.getState().cancelEditing()
        }}
        query=""
      />

    </>
  )
}

function SectionHead({ label, count, className, children }: {
  label: string
  count?: number
  className?: string
  children?: React.ReactNode
}) {
  return (
    <div className={`flex h-8 flex-none items-center gap-2 ${className ?? ""}`}>
      <span className="text-[13px] font-semibold text-[var(--text-2)]">{label}</span>
      {count !== undefined && <span className="text-[13px] tabular-nums text-[var(--text-3)]">{count}</span>}
      {children && <span className="-mr-3 ml-auto flex">{children}</span>}
    </div>
  )
}

/** An entry of the sidebar: the chosen one is filled and white. */
const entry = (active: boolean) =>
  `w-full flex items-center gap-3 px-3 rounded-[10px] text-left cursor-pointer transition-colors duration-150 ${
    active ? "bg-[var(--fill)] text-[var(--text)]" : "text-[var(--text-2)] hover:bg-[var(--fill-soft)] hover:text-[var(--text)]"
  }`

interface NavItemProps {
  icon: React.ReactNode
  label: string
  active: boolean
  onClick: () => void
}

function NavItem({ icon, label, active, onClick }: NavItemProps) {
  return (
    <button onClick={onClick} className={`h-9 ${entry(active)}`}>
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
    <button onClick={onClick} className={`h-9 ${entry(active)}`}>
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
    <button onClick={onClick} className={`h-8 ${entry(active)}`}>
      <span className="h-1 w-1 flex-shrink-0 rounded-full bg-[var(--text-3)]" aria-hidden="true" />
      <span className="flex-1 min-w-0 truncate">{name}</span>
      <span className={`text-[13px] tabular-nums ${active ? "" : "text-[var(--text-3)]"}`}>{count}</span>
    </button>
  )
}
