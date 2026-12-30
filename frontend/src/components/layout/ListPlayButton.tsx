import { Pause, Play } from "lucide-react"
import type { Target } from "@/components/menu/types"
import { usePlayerStore } from "@/stores/playerStore"
import { pressPlay } from "./listPlay"

/** Lies over the picture of a list's row, and is seen while the row is pointed at or has the focus. */
export function ListPlayButton({ id, name, target }: { id: number; name: string; target: () => Target }) {
  const playing = usePlayerStore((s) => s.isPlaying && s.currentSong !== null && s.queuePlaylistId === id)
  const Icon = playing ? Pause : Play
  return (
    <button
      type="button"
      onClick={() => pressPlay(id, target)}
      aria-label={`${playing ? "Pause" : "Play"} ${name}`}
      title={playing ? "Pause" : "Play"}
      className="absolute left-3 top-1/2 z-[3] grid h-8 w-8 -translate-y-1/2 cursor-pointer place-items-center rounded-[7px] bg-[rgb(6_8_14/0.64)] text-[var(--text)] opacity-0 transition-opacity duration-150 hover:bg-[rgb(6_8_14/0.82)] focus-visible:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100"
    >
      <Icon className="h-4 w-4" fill="currentColor" strokeWidth={0} aria-hidden="true" />
    </button>
  )
}
