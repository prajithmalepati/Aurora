/* A playlist's small picture: the one it was given, or the covers of its first songs. */
import { CoverImage } from "@/components/ui/CoverImage"
import { playlistPicture, playlistThumbnail } from "@/lib/playlistImage"
import type { Playlist } from "@/types"
import { CoverStack } from "./CoverStack"

export function PlaylistPicture({ playlist }: { playlist: Pick<Playlist, "id" | "name"> & Partial<Playlist> }) {
  return (
    <CoverImage
      src={playlistPicture(playlist)}
      alt=""
      className="mr-3.5 h-8 w-8 rounded-[7px] object-cover"
      fallback={
        <CoverStack kind="playlists" id={playlist.id}>
          <span className="block" style={{ background: playlistThumbnail(playlist.name) }} />
        </CoverStack>
      }
    />
  )
}
