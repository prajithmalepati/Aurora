import { Pause, Play } from "lucide-react"
import type { Target } from "@/lib/menuTarget"
import { usePlayerStore } from "@/stores/playerStore"
import { pressPlay } from "./listPlay"

/** At the corner of the picture in a list's row, and seen while the row is pointed at or reached by the keys. */
export function ListPlayButton({ id, name, target }: { id: number; name: string; target: () => Target }) {
  const playing = usePlayerStore((s) => s.isPlaying && s.currentSong !== null && s.queuePlaylistId === id)
  const Icon = playing ? Pause : Play
  return (
    <button
      type="button"
      onClick={() => pressPlay(id, target)}
      aria-label={`${playing ? "Pause" : "Play"} ${name}`}
      title={playing ? "Pause" : "Play"}
      className="list-play"
    >
      <Icon className="h-3 w-3" fill="currentColor" strokeWidth={0} aria-hidden="true" />
    </button>
  )
}
