/* One icon for every entry of the menu, the same as the thing has elsewhere in the app. */
import {
  ArrowDown, ArrowDownToLine, ArrowUp, Disc3, FileDown, FolderOpen, ListEnd, ListMusic, ListPlus, ListStart, ListX,
  LocateFixed, Pencil, Play, Plus, RotateCcw, Scissors, SlidersHorizontal, SquarePlay, Radio, Tag, Trash2, Undo2, User, type LucideIcon,
} from "lucide-react"
import type { ItemId } from "@/lib/menuTarget"

export const ICONS: Record<ItemId, LucideIcon> = {
  play: Play,
  next: ListStart,
  queue: ListEnd,
  similar: Radio,
  addToLibrary: Plus,
  choose: SquarePlay,
  playlists: ListPlus,
  tags: Tag,
  album: Disc3,
  artist: User,
  folder: FolderOpen,
  makePlaylists: ListMusic,
  edit: Pencil,
  saveMissing: FileDown,
  editInMix: SlidersHorizontal,
  rename: Pencil,
  trim: Scissors,
  removeFromPlaylist: ListX,
  removeFromQueue: ListX,
  show: LocateFixed,
  moveUp: ArrowUp,
  moveDown: ArrowDown,
  delete: Trash2,
  deleteSongs: Trash2,
  keep: ArrowDownToLine,
  unkeep: Undo2,
  reset: RotateCcw,
}
