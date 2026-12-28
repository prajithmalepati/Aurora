import { api } from "@/lib/api"
import { useFilterStore } from "@/stores/filterStore"
import { useMenu } from "@/stores/menuStore"
import { usePlaylistStore } from "@/stores/playlistStore"
import { useSongStore } from "@/stores/songStore"
import { useTagStore } from "@/stores/tagStore"
import type { ApiResponse, PlaylistDetail } from "@/types"

/** After a change: read again what is on screen, where it stands. */
export async function refresh(): Promise<void> {
  const playlists = usePlaylistStore.getState()
  const open = playlists.activePlaylist?.id
  await Promise.all([
    useSongStore.getState().takeInNewSongs(),
    useTagStore.getState().fetchTags(),
    playlists.fetchPlaylists(),
    // quietly: fetchPlaylistDetail would swap the list for placeholders
    open === undefined
      ? null
      : api.get<ApiResponse<PlaylistDetail>>(`/playlists/${open}`).then(
          (res) => {
            if (usePlaylistStore.getState().activePlaylist?.id === open) {
              usePlaylistStore.setState({ activePlaylist: res.data })
            }
          },
          () => {},
        ),
  ])
  useMenu.setState((s) => ({ revision: s.revision + 1 }))
  if (useFilterStore.getState().query.trim()) void useFilterStore.getState().executeFilter()
}
