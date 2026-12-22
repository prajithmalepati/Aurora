import type { Playlist } from "@/types"
import { playlistThumbnail } from "@/lib/playlistImage"
import { getBaseUrl, withToken } from "@/lib/api"
import { CoverImage } from "@/components/ui/CoverImage"
import { CoverStack } from "./CoverStack"
import { menuProps } from "@/components/menu/menuProps"
import { MoreButton } from "@/components/menu/MoreButton"
import { playlistTarget } from "@/components/menu/targets"

interface PlaylistItemProps {
  playlist: Playlist
  isActive: boolean
  onSelect: (playlistId: number) => void
}

export function PlaylistItem({ playlist, isActive, onSelect }: PlaylistItemProps) {
  const storedImage = playlist.image_url ? withToken(`${getBaseUrl()}${playlist.image_url}`) : null
  const tile = playlistThumbnail(playlist.name)

  const target = () => playlistTarget(playlist)

  return (
    <div className="group has-more relative" {...menuProps(target)}>
    <button
      onClick={() => onSelect(playlist.id)}
      className={`relative w-full flex items-center gap-2.5 px-3 py-1.5 rounded-[10px] text-left cursor-pointer transition-colors duration-150 group-hover:pr-9 group-focus-within:pr-9 ${
        isActive ? "font-[620] text-[var(--text)]" : "text-[var(--text-2)] hover:bg-[var(--fill-soft)] hover:text-[var(--text)]"
      }`}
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
        <span className="flex items-center gap-1.5 text-[13px] tabular-nums text-[var(--text-3)]">
          {/* the colour the user gave this playlist */}
          {playlist.color && (
            <span className="h-2 w-2 flex-none rounded-full" style={{ background: playlist.color }} aria-hidden="true" />
          )}
          {playlist.song_count} {playlist.song_count === 1 ? "song" : "songs"}
        </span>
      </span>
    </button>
    <MoreButton target={target} label={`More for ${playlist.name}`} className="absolute right-1.5 top-1/2 -translate-y-1/2" />
    </div>
  )
}
