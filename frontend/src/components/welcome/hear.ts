/* From words typed at the first start to a song that plays. */
import { usePlaylistStore } from "@/stores/playlistStore"
import { useAddonStore } from "@/stores/addonStore"
import { useSongStore } from "@/stores/songStore"
import { useYouTubeStore } from "@/stores/youtubeStore"
import { playFound } from "@/lib/similar"
import { newLoad } from "@/mix/play"
import { stage } from "@/night/appStage"
import type { Addon } from "@/types"

const switchOn = async (source: Addon) => {
  if (!source.enabled) await useAddonStore.getState().toggleAddon(source.id, true)
}

/** Plays the first song that is found; similar ones come next, and the others are on the page behind it. */
export async function hear(source: Addon, words: string): Promise<void> {
  const load = newLoad()
  await switchOn(source)
  useYouTubeStore.getState().setQuery(words)
  const answer = useYouTubeStore.getState().load(source.id)
  useSongStore.getState().setView({ kind: "youtube" })
  await answer
  const { query, songs } = useYouTubeStore.getState()
  // something else may have been searched for or played by now
  if (query !== words || !songs.length || load.stale()) return
  void playFound(songs[0], songs, load)
  stage.lift(true)
}

/** Opens the playlist that has just come in, its songs playing from YouTube. */
export async function openNewest(source: Addon): Promise<void> {
  await switchOn(source)
  const { playlists } = usePlaylistStore.getState()
  const newest = Math.max(...playlists.map((p) => p.id))
  useSongStore.getState().setView(Number.isFinite(newest) ? { kind: "playlist", playlistId: newest } : { kind: "youtube" })
}
