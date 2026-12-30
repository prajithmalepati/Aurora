/* The one smooth playhead, kept in step with the player store. It updates inside the store's own change, so a seek is
   already in the clock when the call that made it returns. */
import { usePlayerStore } from "@/stores/playerStore"
import { SmoothClock } from "./clock"

export const playerClock = new SmoothClock()

type State = ReturnType<typeof usePlayerStore.getState>

const follow = (s: State) =>
  playerClock.set({
    songId: s.currentSong?.id ?? null,
    seek: s.seek,
    // a song that joins later stands at its start until it is heard
    playing: s.isPlaying && !s.joinsLater,
    buffering: s.isBuffering,
    duration: s.duration,
  })

follow(usePlayerStore.getState())
usePlayerStore.subscribe(follow)

export const playerPosition = (): number => playerClock.get()
