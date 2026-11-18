import { createPortal } from "react-dom"
import { useEffect, useRef, useState } from "react"
import { X, MicVocal } from "lucide-react"
import { motion, AnimatePresence, useReducedMotion } from "motion/react"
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
          className={`text-left px-3 py-1.5 rounded-md text-[15px] leading-snug border-l-2 transition-colors duration-150 hover:bg-[var(--aurora-surface-hover)] ${
            i === active
              ? "font-medium text-[var(--aurora-text)] border-[var(--aurora-accent-interactive)]"
              : "text-[var(--aurora-text-tertiary)] border-transparent hover:text-[var(--aurora-text-secondary)]"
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
      <MicVocal className="h-8 w-8 text-[var(--aurora-text-tertiary)] opacity-40" />
      <p className="font-display-italic text-[15px] text-[var(--aurora-text-tertiary)]">
        No lyrics found for this song
      </p>
      <p className="text-[11px] text-[var(--aurora-text-tertiary)] text-center">
        Aurora reads a .lrc file beside the song, then lyrics embedded in its tags
      </p>
      {!online && (
        <div
          className="mt-3 w-full rounded-lg px-3 py-2.5"
          style={{
            background: "var(--aurora-surface-inset)",
            boxShadow: "inset 0 0 0 1px var(--aurora-rim)",
          }}
        >
          <p className="text-[13px] text-[var(--aurora-text)] font-medium">Look up lyrics online</p>
          <p className="text-[10px] text-[var(--aurora-text-tertiary)] mt-0.5">
            Sends the title, artist, album and duration to lrclib.net
          </p>
          <button
            onClick={onOpenSettings}
            className="mt-2 text-[12px] text-[var(--aurora-accent-interactive)] hover:underline"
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
  const reduced = useReducedMotion()
  const closeRef = useRef<HTMLButtonElement | null>(null)
  const onCloseRef = useRef(onClose)
  useEffect(() => { onCloseRef.current = onClose }, [onClose])

  // Focus moves into the panel on open, Escape closes, focus returns to the opener.
  useEffect(() => {
    if (!open) return
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const raf = requestAnimationFrame(() => closeRef.current?.focus())
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onCloseRef.current()
    }
    document.addEventListener("keydown", onKey)
    return () => {
      cancelAnimationFrame(raf)
      document.removeEventListener("keydown", onKey)
      opener?.focus()
    }
  }, [open])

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

  return createPortal(
    <AnimatePresence>
      {open && (
        <>
          <motion.div
            className="fixed inset-0 z-40 bg-black/50"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.2 }}
            onClick={onClose}
          />
          <motion.div
            className="fixed right-0 top-0 bottom-0 z-50 w-[380px] max-w-[90vw] flex flex-col"
            style={{
              background: "var(--aurora-surface)",
              boxShadow: "-8px 0 30px rgba(0,0,0,0.5)",
              borderLeft: "1px solid var(--aurora-rim)",
            }}
            initial={{ x: "100%" }}
            animate={{ x: 0 }}
            exit={{ x: "100%" }}
            transition={reduced ? { duration: 0 } : { type: "spring", stiffness: 300, damping: 30 }}
            role="dialog"
            aria-modal="true"
            aria-label="Lyrics"
          >
            <div
              className="flex items-center justify-between px-5 py-4 flex-shrink-0"
              style={{ borderBottom: "1px solid var(--aurora-rim)" }}
            >
              <div className="flex items-center gap-2 min-w-0">
                <MicVocal className="h-4 w-4 flex-shrink-0 text-[var(--aurora-text-secondary)]" strokeWidth={1.5} />
                <h2 className="font-display text-[16px] text-[var(--aurora-text)]">Lyrics</h2>
                {title && (
                  <span className="text-[10px] text-[var(--aurora-text-tertiary)] truncate">{title}</span>
                )}
                {lyrics?.source && (
                  <span className="text-[10px] text-[var(--aurora-text-tertiary)] flex-shrink-0">
                    · {SOURCE_LABEL[lyrics.source]}
                  </span>
                )}
              </div>
              <button
                ref={closeRef}
                onClick={onClose}
                className="h-8 w-8 rounded-md flex items-center justify-center text-[var(--aurora-text-tertiary)] hover:text-[var(--aurora-text)] hover:bg-white/[0.04] transition-colors"
                aria-label="Close lyrics panel"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto">
              {songId === undefined ? (
                <EmptyState online={online} onOpenSettings={() => { setView({ kind: "settings" }); onClose() }} />
              ) : !current ? (
                <p className="font-display-italic text-[15px] text-[var(--aurora-text-tertiary)] text-center py-20">
                  Looking for lyrics
                </p>
              ) : !current.lyrics ? (
                <p className="font-display-italic text-[15px] text-[var(--aurora-text-tertiary)] text-center py-20">
                  Could not load lyrics
                </p>
              ) : lyrics && lyrics.synced && lyrics.synced.length > 0 ? (
                <SyncedLyrics lines={lyrics.synced} seekTo={seekTo} />
              ) : hasContent && lyrics?.plain ? (
                <pre className="px-5 py-5 whitespace-pre-wrap font-sans text-[14px] leading-relaxed text-[var(--aurora-text-secondary)]">
                  {lyrics.plain}
                </pre>
              ) : (
                <EmptyState online={online} onOpenSettings={() => { setView({ kind: "settings" }); onClose() }} />
              )}
            </div>
          </motion.div>
        </>
      )}
    </AnimatePresence>,
    document.body
  )
}
