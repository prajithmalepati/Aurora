import { useState } from "react"
import { MicVocal } from "lucide-react"
import { usePlayerStore } from "@/stores/playerStore"
import { LyricsPanel } from "@/components/lyrics/LyricsPanel"

/** Player-bar button + its panel. Same look as the queue button beside it. */
export function LyricsButton({ seekTo, iconClass }: { seekTo: (s: number) => void; iconClass: string }) {
  const [open, setOpen] = useState(false)
  const hasSong = usePlayerStore((s) => s.currentSong !== null)
  return (
    <>
      <button
        onClick={() => setOpen(true)}
        disabled={!hasSong}
        className="transition-colors duration-150 disabled:opacity-40 disabled:pointer-events-none text-[var(--aurora-text-secondary)] hover:text-[var(--aurora-text)]"
        aria-label="Open lyrics"
      >
        <MicVocal className={iconClass} strokeWidth={1.5} />
      </button>
      <LyricsPanel open={open} onClose={() => setOpen(false)} seekTo={seekTo} />
    </>
  )
}
