import { useState } from "react"
import { ListFilter, MoreHorizontal, Pencil, Edit3, Trash2 } from "lucide-react"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { CoverStack } from "@/components/playlists/CoverStack"
import type { SmartPlaylistDefinition } from "@/types"
import { useSmartPlaylistStore } from "@/stores/smartPlaylistStore"
import { toast } from "@/lib/toast"

interface SmartPlaylistItemProps {
  sp: SmartPlaylistDefinition
  isActive: boolean
  onSelect: () => void
  onEditInMix: (sp: SmartPlaylistDefinition) => void
  onRename: (sp: SmartPlaylistDefinition) => void
}

export function SmartPlaylistItem({ sp, isActive, onSelect, onEditInMix, onRename }: SmartPlaylistItemProps) {
  const deleteSmartPlaylist = useSmartPlaylistStore((s) => s.deleteSmartPlaylist)
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)

  const handleDelete = async () => {
    try {
      await deleteSmartPlaylist(sp.id)
      toast.success(`"${sp.name}" deleted`)
    } catch {
      toast.error("Failed to delete smart playlist")
    }
  }

  return (
    <>
      <div
        onContextMenu={(e) => {
          e.preventDefault()
          setMenuOpen(true)
        }}
        className={`group w-full flex items-center gap-2.5 h-11 pr-3 rounded-[10px] transition-colors duration-150 ${
          isActive ? "font-[620] text-[var(--text)]" : "text-[var(--text-2)] hover:bg-[var(--fill-soft)] hover:text-[var(--text)]"
        }`}
      >
        <button
          onClick={onSelect}
          className="flex-1 min-w-0 self-stretch flex items-center gap-2.5 pl-3 rounded-[10px] text-left cursor-pointer"
        >
          <CoverStack kind="smart-playlists" id={sp.id} state={sp.query}>
            <ListFilter className="h-3.5 w-3.5 mx-auto" strokeWidth={1.5} />
          </CoverStack>
          <span className="flex-1 min-w-0 truncate">
            {sp.emoji ? `${sp.emoji} ` : ""}{sp.name}
          </span>
        </button>
        {/* Overflow menu — visible on hover */}
        <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
          <DropdownMenuTrigger
            className="flex-shrink-0 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 data-popup-open:opacity-100 transition-opacity duration-150 h-6 w-6 rounded-full flex items-center justify-center text-[var(--text-3)] hover:text-[var(--text)] hover:bg-white/[0.06]"
            onClick={(e) => { e.stopPropagation(); setMenuOpen(true) }}
            aria-label="Smart playlist actions"
          >
            <MoreHorizontal className="h-3 w-3" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" side="bottom" sideOffset={4}>
            <DropdownMenuItem
              onClick={() => onEditInMix(sp)}
            >
              <Pencil className="h-3.5 w-3.5" />
              Edit in Mix
            </DropdownMenuItem>
            <DropdownMenuItem
              onClick={() => onRename(sp)}
            >
              <Edit3 className="h-3.5 w-3.5" />
              Rename
            </DropdownMenuItem>
            <DropdownMenuItem
              variant="destructive"
              onClick={() => setDeleteOpen(true)}
            >
              <Trash2 className="h-3.5 w-3.5" />
              Delete
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      {/* Delete confirmation dialog */}
      <AlertDialog open={deleteOpen} onOpenChange={setDeleteOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete smart playlist</AlertDialogTitle>
            <AlertDialogDescription>
              Are you sure you want to delete <strong>{sp.name}</strong>? This cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={handleDelete}>
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
