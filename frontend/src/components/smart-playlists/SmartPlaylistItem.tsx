import { ListFilter } from "lucide-react"
import { menuProps } from "@/components/menu/menuProps"
import { MoreButton } from "@/components/menu/MoreButton"
import { smartTarget } from "@/components/menu/targets"
import type { SmartPlaylistDefinition } from "@/types"

interface SmartPlaylistItemProps {
  sp: SmartPlaylistDefinition
  isActive: boolean
  onSelect: () => void
}

export function SmartPlaylistItem({ sp, isActive, onSelect }: SmartPlaylistItemProps) {
  const target = () => smartTarget(sp)
  return (
    <div
      {...menuProps(target)}
      className={`has-more w-full flex items-center gap-2.5 h-9 pr-2 rounded-[10px] transition-colors duration-150 ${
        isActive ? "bg-[var(--fill)] text-[var(--text)]" : "text-[var(--text-2)] hover:bg-[var(--fill-soft)] hover:text-[var(--text)]"
      }`}
    >
      <button
        onClick={onSelect}
        className="flex-1 min-w-0 self-stretch flex items-center gap-2.5 pl-3 rounded-[10px] text-left cursor-pointer"
      >
        <ListFilter className="h-3.5 w-3.5 flex-shrink-0" strokeWidth={1.5} />
        <span className="flex-1 min-w-0 truncate">
          {sp.emoji ? `${sp.emoji} ` : ""}{sp.name}
        </span>
      </button>
      <MoreButton target={target} label={`More for ${sp.name}`} />
    </div>
  )
}
