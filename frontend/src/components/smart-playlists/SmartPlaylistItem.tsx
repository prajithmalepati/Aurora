import { ListFilter } from "lucide-react"
import { menuProps } from "@/components/menu/menuProps"
import { MoreButton } from "@/components/menu/MoreButton"
import { smartTarget } from "@/components/menu/targets"
import { CoverStack } from "@/components/playlists/CoverStack"
import type { SmartPlaylistDefinition } from "@/types"
import { entry } from "@/components/layout/sidebarEntry"
import { ListPlayButton } from "@/components/layout/ListPlayButton"
import { playList } from "@/components/layout/listPlay"

interface SmartPlaylistItemProps {
  sp: SmartPlaylistDefinition
  isActive: boolean
  onSelect: () => void
}

export function SmartPlaylistItem({ sp, isActive, onSelect }: SmartPlaylistItemProps) {
  const target = () => smartTarget(sp)
  return (
    <div className="group has-more relative" {...menuProps(target)}>
      <button
        onClick={onSelect}
        onDoubleClick={() => playList(sp.id, target)}
        aria-current={isActive ? "page" : undefined}
        className={`h-11 gap-2.5 group-hover:pr-9 group-focus-within:pr-9 ${entry(isActive)}`}
      >
        <CoverStack kind="smart-playlists" id={sp.id} rule={sp.query}>
          <ListFilter className="h-3.5 w-3.5 mx-auto" strokeWidth={1.5} />
        </CoverStack>
        <span className="flex-1 min-w-0 truncate">
          {sp.emoji ? `${sp.emoji} ` : ""}{sp.name}
        </span>
      </button>
      <ListPlayButton id={sp.id} name={sp.name} target={target} />
      <MoreButton target={target} label={`More for ${sp.name}`} className="!absolute right-1.5 top-1/2 -translate-y-1/2" />
    </div>
  )
}
