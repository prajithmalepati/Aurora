import { api } from "@/lib/api"
import { errorMessage } from "@/lib/errorMessage"
import { toast } from "@/lib/toast"
import { usePlaylistStore } from "@/stores/playlistStore"

/** A playlist for every folder at or below `path` that has none yet. */
export async function makeFolderPlaylists(path: string): Promise<void> {
  try {
    const res = await api.post<{ data: { created: number } }>("/folders/playlists", { path })
    const { created } = res.data
    if (created === 0) toast("These folders already have playlists")
    else toast.success(created === 1 ? "Made 1 playlist" : `Made ${created} playlists`)
    await usePlaylistStore.getState().fetchPlaylists()
  } catch (e: unknown) {
    toast.error(errorMessage(e) ?? "Could not make the playlists")
  }
}
