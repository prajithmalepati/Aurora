/* Lyrics on the song page: they stand in the sky, and the cover steps aside for them. */
import { useEffect, useMemo, useRef } from "react"
import { LineWords } from "@/components/lyrics/LineWords"
import { LyricsOffer } from "@/components/lyrics/LyricsOffer"
import { useFollow } from "@/components/lyrics/useFollow"
import { useSongLyrics } from "@/components/lyrics/useSongLyrics"
import { activeLineIndex, withWaits } from "@/lib/lyrics"
import { requestSeek } from "@/lib/seekBridge"
import { stage } from "@/night/appStage"
import { useStage } from "@/night/stage"
import { usePanelStore } from "@/stores/panelStore"
import { usePlayerStore } from "@/stores/playerStore"
import type { LyricLine } from "@/types/lyrics"

const NO_LINES: LyricLine[] = []

export function SkyLyrics({ songId }: { songId: number }) {
  const lifted = useStage((s) => s.lifted)
  const open = usePanelStore((s) => s.open === "lyrics") && lifted
  const { loaded, lyrics, online, looking } = useSongLyrics(songId, open)
  const lines = lyrics?.synced || NO_LINES

  useEffect(() => stage.setAside(open), [open])

  const words = lyrics?.plain
  const offer = <LyricsOffer lyrics={lyrics} online={online} looking={looking} />
  return (
    <div className="sky-lyrics" inert={!open} aria-label="Lyrics">
      <div className="sky-page">
        {lines.length > 0 ? (
          <SkyLines lines={lines} />
        ) : (
          <div className="sky-words" data-words={words ? "" : undefined} tabIndex={words ? 0 : undefined}>
            {words ? <p>{words}</p> : <p role="status">{loaded ? "No lyrics found for this song." : "Looking for the words…"}</p>}
            {loaded && !words && offer}
          </div>
        )}
      </div>
      {words && lines.length === 0 && offer}
    </div>
  )
}

export function SkyLines({ lines: sung }: { lines: LyricLine[] }) {
  const lines = useMemo(() => withWaits(sung), [sung])
  const box = useRef<HTMLDivElement>(null)
  const active = usePlayerStore((s) => activeLineIndex(lines, s.seek))
  // the line being sung stands a little above the middle
  const { release, scrolledByHand } = useFollow(box, active, lines, 0.44)
  return (
    <div ref={box} className="sky-lines" {...scrolledByHand}>
      <div>
        {lines.map((l, i) => (
          <button key={i} data-far={Math.min(4, Math.abs(i - Math.max(0, active)))} aria-current={i === active || undefined}
            onClick={() => {
              release()
              requestSeek(l.t_ms / 1000)
            }}>
            <LineWords line={l.line} />
          </button>
        ))}
      </div>
    </div>
  )
}
