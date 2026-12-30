import type { Playlist } from "@/types"
import { playlistThumbnail } from "@/lib/playlistImage"
import { getBaseUrl, withToken } from "@/lib/api"
import { CoverImage } from "@/components/ui/CoverImage"
import { CoverStack } from "./CoverStack"
import { KeptMark } from "@/components/kept/KeptCount"
import { menuProps } from "@/components/menu/menuProps"
import { MoreButton } from "@/components/menu/MoreButton"
import { playlistTarget } from "@/components/menu/targets"
import { entry } from "@/components/layout/sidebarEntry"
import { ListPlayButton } from "@/components/layout/ListPlayButton"
import { playList } from "@/components/layout/listPlay"
import { useSongDrag } from "@/components/songs/songDrag"
import { usePlayed } from "@/stores/playedStore"
import { useRowSource } from "@/stores/youtubeStore"

interface PlaylistItemProps {
  playlist: Playlist
  isActive: boolean
  onSelect: (playlistId: number) => void
}

export function PlaylistItem({ playlist, isActive, onSelect }: PlaylistItemProps) {
  const storedImage = playlist.image_url ? withToken(`${getBaseUrl()}${playlist.image_url}`) : null
  const tile = playlistThumbnail(playlist.name)

  const target = () => playlistTarget(playlist)
  // with YouTube on, the songs it waits for play as well
  const online = useRowSource()
  const kept = usePlayed((s) => s.from.size > 0)
  const count = playlist.song_count + (online || kept ? (playlist.waiting_count ?? 0) : 0)
  // songs held over it light it like the open one
  const lit = useSongDrag((s) => s.over?.id === playlist.id) || isActive

  return (
    <div className="group has-more relative" data-playlist={playlist.id} {...menuProps(target)}>
    <button
      onClick={() => onSelect(playlist.id)}
      onDoubleClick={() => count > 0 && playList(playlist.id, target)}
      aria-current={isActive ? "page" : undefined}
      className={`relative gap-2.5 py-1.5 group-hover:pr-9 group-focus-within:pr-9 ${entry(lit)}`}
    >
      {/* Thumbnail — 32x32 square */}
      <span className="flex-shrink-0">
        <CoverImage
          src={storedImage}
          alt=""
          className="w-8 h-8 mr-3.5 rounded-[7px] object-cover"
          fallback={
            <CoverStack kind="playlists" id={playlist.id}>
              <span className="block" style={{ background: tile }} />
            </CoverStack>
          }
        />
      </span>

      {/* Name + count */}
      <span className="flex-1 min-w-0 flex flex-col">
        <span className="truncate leading-tight">
          {playlist.emoji ? `${playlist.emoji} ` : ""}
          {playlist.name}
        </span>
        <span className={`flex items-center gap-1.5 text-[13px] tabular-nums ${lit ? "text-[var(--text-2)]" : "text-[var(--text-3)]"}`}>
          {count} {count === 1 ? "song" : "songs"}
          <KeptMark of={{ playlist: playlist.id }} />
        </span>
      </span>
    </button>
    {count > 0 && <ListPlayButton id={playlist.id} name={playlist.name} target={target} />}
    <MoreButton target={target} label={`More for ${playlist.name}`} className="absolute right-1.5 top-1/2 -translate-y-1/2" />
    </div>
  )
}
