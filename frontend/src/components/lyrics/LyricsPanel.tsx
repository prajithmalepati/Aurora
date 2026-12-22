import { SidePanel } from "@/components/ui/SidePanel"
import { useEffect, useRef, useState } from "react"
import { MicVocal } from "lucide-react"
import { api } from "@/lib/api"
import { activeLineIndex } from "@/lib/lyrics"
import { usePlayerStore } from "@/stores/playerStore"
import { useSettingsStore } from "@/stores/settingsStore"
import { useSongStore } from "@/stores/songStore"
import type { Lyrics } from "@/types/lyrics"

const SOURCE_LABEL: Record<string, string> = {
  lrc_file: ".lrc file",
  embedded: "Embedded tag",
  lrclib: "LRCLIB",
}

/** A result is tied to the request it answers, so a stale one reads as loading. */
type Result = { key: string; lyrics: Lyrics | null }

function SyncedLyrics({ lines, seekTo }: { lines: NonNullable<Lyrics["synced"]>; seekTo: (s: number) => void }) {
  // Re-renders only when the active line changes, not on every seek tick.
  const active = usePlayerStore((s) => activeLineIndex(lines, s.seek))
  const activeRef = useRef<HTMLButtonElement | null>(null)

  useEffect(() => {
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches
    activeRef.current?.scrollIntoView({ block: "center", behavior: reduced ? "auto" : "smooth" })
  }, [active])

  return (
    <div className="px-3 py-[40vh] flex flex-col gap-0.5">
      {lines.map((l, i) => (
        <button
          key={i}
          ref={i === active ? activeRef : undefined}
          onClick={() => seekTo(l.t_ms / 1000)}
          aria-current={i === active ? "true" : undefined}
          className={`text-left px-3 py-1.5 rounded-md text-[15px] leading-snug border-l-2 transition-colors duration-150 hover:bg-[var(--fill-soft)] ${
            i === active
              ? "font-medium text-[var(--text)] border-[var(--night-lit)]"
              : "text-[var(--text-3)] border-transparent hover:text-[var(--text-2)]"
          }`}
        >
          {l.line || " "}
        </button>
      ))}
    </div>
  )
}

function EmptyState({ online, onOpenSettings }: { online: boolean; onOpenSettings: () => void }) {
  return (
    <div className="flex flex-col items-center justify-center py-20 gap-3 px-5">
      <MicVocal className="h-8 w-8 text-[var(--text-3)]" />
      <p className="text-[15px] text-[var(--text-3)]">
        No lyrics found for this song
      </p>
      <p className="text-[13px] text-[var(--text-3)] text-center">
        Aurora reads a .lrc file beside the song, then lyrics embedded in its tags
      </p>
      {!online && (
        <div
          className="mt-3 w-full rounded-lg px-3 py-2.5"
          style={{
            background: "var(--fill-soft)",
            boxShadow: "inset 0 0 0 1px var(--hair)",
          }}
        >
          <p className="text-[13px] text-[var(--text)] font-medium">Look up lyrics online</p>
          <p className="text-[13px] text-[var(--text-3)] mt-0.5">
            Sends the title, artist, album and duration to lrclib.net
          </p>
          <button
            onClick={onOpenSettings}
            className="mt-2 text-[13px] text-[var(--night-lit)] hover:underline"
          >
            Turn on in Settings
          </button>
        </div>
      )}
    </div>
  )
}

interface LyricsPanelProps {
  open: boolean
  onClose: () => void
  seekTo: (seconds: number) => void
}

export function LyricsPanel({ open, onClose, seekTo }: LyricsPanelProps) {
  const songId = usePlayerStore((s) => s.currentSong?.id)
  const title = usePlayerStore((s) => s.currentSong?.title)
  const online = useSettingsStore((s) => s.lyricsOnlineLookup)
  const setView = useSongStore((s) => s.setView)
  const [result, setResult] = useState<Result | null>(null)
  const key = `${songId}:${online}`
  const current = result && result.key === key ? result : null
  useEffect(() => {
    if (!open || songId === undefined) return
    let cancelled = false
    api
      .get<{ data: Lyrics }>(`/songs/${songId}/lyrics${online ? "?online=1" : ""}`)
      .then((res) => { if (!cancelled) setResult({ key, lyrics: res.data }) })
      .catch(() => { if (!cancelled) setResult({ key, lyrics: null }) })
    return () => { cancelled = true }
  }, [open, songId, online, key])

  const lyrics = current?.lyrics ?? null
  const hasContent = !!lyrics && ((lyrics.synced?.length ?? 0) > 0 || !!lyrics.plain)

  return (
    <SidePanel
      open={open}
      onClose={onClose}
      label="Lyrics"
      closeLabel="Close lyrics panel"
      head={
        <>
          <MicVocal className="h-4 w-4 flex-shrink-0 text-[var(--text-2)]" strokeWidth={1.5} />
          <h2 className="sec-title text-[var(--text)]">Lyrics</h2>
          {title && <span className="text-[13px] text-[var(--text-3)] truncate">{title}</span>}
          {lyrics?.source && (
            <span className="text-[13px] text-[var(--text-3)] flex-shrink-0">· {SOURCE_LABEL[lyrics.source]}</span>
          )}
        </>
      }
    >
            <div className="flex-1 overflow-y-auto">
              {songId === undefined ? (
                <EmptyState online={online} onOpenSettings={() => { setView({ kind: "settings" }); onClose() }} />
              ) : !current ? (
                <p className="text-[15px] text-[var(--text-3)] text-center py-20">
                  Looking for lyrics
                </p>
              ) : !current.lyrics ? (
                <p className="text-[15px] text-[var(--text-3)] text-center py-20">
                  Could not load lyrics
                </p>
              ) : lyrics && lyrics.synced && lyrics.synced.length > 0 ? (
                <SyncedLyrics lines={lyrics.synced} seekTo={seekTo} />
              ) : hasContent && lyrics?.plain ? (
                <pre className="px-5 py-5 whitespace-pre-wrap font-sans text-[14px] leading-relaxed text-[var(--text-2)]">
                  {lyrics.plain}
                </pre>
              ) : (
                <EmptyState online={online} onOpenSettings={() => { setView({ kind: "settings" }); onClose() }} />
              )}
            </div>
    </SidePanel>
  )
}
