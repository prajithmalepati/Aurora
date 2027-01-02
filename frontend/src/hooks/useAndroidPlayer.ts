/* The phone's counterpart of useAudioPlayer: Android's own player makes the sound. */
import { useCallback, useEffect } from "react"
import { addPluginListener, invoke } from "@tauri-apps/api/core"
import { startAndroidPlayer, type PlayerLink, type PlayerReport } from "@/lib/androidPlayer"
import { usePlayerStore } from "@/stores/playerStore"

const PLUGIN = "plugin:aurora-mobile|"

const link: PlayerLink = {
  set: (order) => invoke(`${PLUGIN}player_set`, { ...order }),
  state: () => invoke<PlayerReport>(`${PLUGIN}player_state`),
  ack: (seqs) => invoke(`${PLUGIN}player_ack`, { seqs }),
  onChanged: (run) => {
    addPluginListener("aurora-mobile", "changed", run).catch((e) => console.warn("[android] listen", e))
  },
}

let stop: (() => void) | null = null

export function useAndroidPlayer() {
  // one for the life of the page: the listener on the plugin cannot be taken back
  // eslint-disable-next-line aurora/no-new-effect -- Android's player is started with the page
  useEffect(() => {
    stop ??= startAndroidPlayer(link)
  }, [])
  // a seek is a place in the store that the window did not get from the player
  const seekTo = useCallback((seconds: number) => usePlayerStore.getState().setSeek(seconds), [])
  return { seekTo }
}
