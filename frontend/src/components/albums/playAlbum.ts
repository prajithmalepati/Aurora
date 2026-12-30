import { errorMessage } from "@/lib/errorMessage"
import { toast } from "@/lib/toast"
import { newLoad } from "@/mix/play"
import { isPlayable } from "@/stores/playerStore"
import type { AlbumInfo } from "@/types"
import { fetchAlbum } from "./fetchAlbum"

/** Play on an album's cover, unless something else has been started while its songs were on their way. */
export async function playAlbum({ album_name: name, album_artist: artist }: AlbumInfo): Promise<void> {
  const load = newLoad()
  try {
    const playable = (await fetchAlbum(name, artist)).filter(isPlayable)
    if (load.stale()) return
    if (playable.length) load.play(playable[0], playable, null, { kind: "album", name, by: artist })
    else toast.error("No playable files")
  } catch (e: unknown) {
    if (!load.stale()) toast.error(errorMessage(e))
  }
}
