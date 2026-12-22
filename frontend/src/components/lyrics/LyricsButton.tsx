import { useState } from "react"
import { MicVocal } from "lucide-react"
import { usePlayerStore } from "@/stores/playerStore"
import { LyricsPanel } from "@/components/lyrics/LyricsPanel"

/** Player-bar button + its panel. Same look as the queue button beside it. */
export function LyricsButton({ seekTo }: { seekTo: (s: number) => void }) {
  const [open, setOpen] = useState(false)
  const hasSong = usePlayerStore((s) => s.currentSong !== null)
  return (
    <>
      <button
        onClick={() => setOpen(true)}
        disabled={!hasSong}
        className="night-ib"
        aria-label="Open lyrics"
      >
        <MicVocal size={18} strokeWidth={1.75} />
      </button>
      <LyricsPanel open={open} onClose={() => setOpen(false)} seekTo={seekTo} />
    </>
  )
}
