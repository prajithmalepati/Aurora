/* Lyrics on the song page: they stand in the sky, and the cover steps aside for them. Draft. */
import { useEffect, useRef, useState } from "react"
import { api } from "@/lib/api"
import { activeLineIndex } from "@/lib/lyrics"
import { requestSeek } from "@/lib/seekBridge"
import { stage } from "@/night/appStage"
import { useStage } from "@/night/stage"
import { usePanelStore } from "@/stores/panelStore"
import { usePlayerStore } from "@/stores/playerStore"
import { useSettingsStore } from "@/stores/settingsStore"
import type { Lyrics } from "@/types/lyrics"

const NO_LINES: NonNullable<Lyrics["synced"]> = []

export function SkyLyrics({ songId }: { songId: number }) {
  const lifted = useStage((s) => s.lifted)
  const open = usePanelStore((s) => s.open === "lyrics") && lifted
  const online = useSettingsStore((s) => s.lyricsOnlineLookup)
  const [held, setHeld] = useState<{ id: number; lyrics: Lyrics | null } | null>(null)
  const box = useRef<HTMLDivElement>(null)
  const lines = (held?.id === songId && held.lyrics?.synced) || NO_LINES
  const active = usePlayerStore((s) => activeLineIndex(lines, s.seek))

  useEffect(() => stage.setAside(open), [open])
  useEffect(() => {
    if (!open) return
    let current = true
    const keep = (lyrics: Lyrics | null) => current && setHeld({ id: songId, lyrics })
    void api.get<{ data: Lyrics }>(`/songs/${songId}/lyrics${online ? "?online=1" : ""}`).then((r) => keep(r.data), () => keep(null))
    return () => {
      current = false
    }
  }, [open, songId, online])
  // the line being sung stands a little above the middle
  useEffect(() => {
    const line = box.current?.children[Math.max(0, active)] as HTMLElement | undefined
    if (line) box.current!.style.transform = `translateY(${-(line.offsetTop + line.offsetHeight / 2)}px)`
  }, [active, lines])

  const loaded = held?.id === songId
  const words = loaded ? held.lyrics?.plain : null
  return (
    <div className="sky-lyrics" inert={!open} aria-label="Lyrics">
      {lines.length > 0 ? (
        <div ref={box} className="sky-lines">
          {lines.map((l, i) => (
            <button key={i} data-far={Math.min(4, Math.abs(i - Math.max(0, active)))} aria-current={i === active || undefined}
              onClick={() => requestSeek(l.t_ms / 1000)}>
              {l.line || "\u00a0"}
            </button>
          ))}
        </div>
      ) : (
        <div className="sky-words" data-words={words ? "" : undefined} tabIndex={words ? 0 : undefined}>
          {words ? <p>{words}</p> : <p role="status">{loaded ? "No lyrics found for this song." : "Looking for the words…"}</p>}
        </div>
      )}
    </div>
  )
}
