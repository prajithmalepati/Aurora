import { useEffect } from "react"
import { MicVocal } from "lucide-react"
import { usePlayerStore } from "@/stores/playerStore"
import { usePanelStore } from "@/stores/panelStore"
import { useStage } from "@/night/stage"
import { LyricsPanel } from "@/components/lyrics/LyricsPanel"

/** Player-bar button + its panel. Same look as the queue button beside it. */
export function LyricsButton({ seekTo }: { seekTo: (s: number) => void }) {
  const open = usePanelStore((s) => s.open === "lyrics")
  const { toggle, close } = usePanelStore.getState()
  // the button leaves with the queue; its panel does not come back by itself
  useEffect(
    () => () => {
      if (usePanelStore.getState().open === "lyrics") usePanelStore.getState().close()
    },
    [],
  )
  // on the song page the words stand in the sky, see SkyLyrics
  const lifted = useStage((s) => s.lifted)
  const hasSong = usePlayerStore((s) => s.currentSong !== null)
  return (
    <>
      <button
        onClick={() => toggle("lyrics")}
        aria-expanded={open}
        disabled={!hasSong}
        className="night-ib"
        aria-label="Open lyrics"
      >
        <MicVocal size={18} strokeWidth={1.75} />
      </button>
      <LyricsPanel open={open && !lifted} onClose={close} seekTo={seekTo} />
    </>
  )
}
