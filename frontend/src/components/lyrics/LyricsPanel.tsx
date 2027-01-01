import { SidePanel } from "@/components/layout/SidePanel"
import { useMemo, useRef } from "react"
import { MicVocal } from "lucide-react"
import { activeLineIndex, hasKana, hasWords, shiftedBy, withLatin, withWaits } from "@/lib/lyrics"
import { usePlayerStore } from "@/stores/playerStore"
import { useSettingsStore } from "@/stores/settingsStore"
import { PlainLines, Sung } from "./Pronunciation"
import { WordTools } from "./Translation"
import { NothingHereWays } from "./LyricsFix"
import { LyricsOffer } from "./LyricsOffer"
import { nothingHere } from "./say"
import { SteadyBox } from "./SteadyBox"
import { singNow, useShift, useTiming } from "./timing"
import { useEnglish } from "./useEnglish"
import { useFollow } from "./useFollow"
import { useSongLyrics } from "./useSongLyrics"
import type { English } from "@/stores/translationStore"
import type { Lyrics } from "@/types/lyrics"

const SOURCE_LABEL: Record<string, string> = {
  lrc_file: ".lrc file",
  embedded: "Embedded tag",
  lrclib: "LRCLIB",
  lrclib_other: "LRCLIB",
  chosen: "Your choice",
  typed: "Your text",
}

interface SyncedLyricsProps {
  lines: NonNullable<Lyrics["synced"]>
  english?: English
  seekTo: (s: number) => void
  /** whose they are, and how far they were moved */
  song?: number
  shift?: number
}

export function SyncedLyrics({ lines: sung, english, seekTo, song, shift = 0 }: SyncedLyricsProps) {
  const timing = useTiming(song)
  const lines = useMemo(() => withWaits(sung), [sung])
  const japanese = useMemo(() => sung.some((l) => hasKana(l.line)), [sung])
  // Re-renders only when the active line changes, not on every seek tick.
  const active = usePlayerStore((s) => activeLineIndex(lines, s.seek))
  const box = useRef<HTMLDivElement>(null)
  const { release, scrolledByHand } = useFollow(box, active, lines, 0.5, english)
  // a wait stands before the first line
  const waits = lines.length - sung.length

  return (
    <div ref={box} className="relative flex-1 min-h-0 overflow-y-auto [overflow-anchor:none]" {...scrolledByHand}>
      {/* the first lines stand at the top; the room below lets the last one come to the middle */}
      <div className="px-3 pt-2 pb-[50vh] flex flex-col gap-0.5">
        {lines.map((l, i) => (
          <button
            key={i}
            onClick={() => {
              release()
              if (!timing || song === undefined) seekTo(Math.max(0, l.t_ms) / 1000)
              else if (hasWords(l.line)) singNow(song, l.t_ms, shift)
            }}
            aria-current={i === active ? "true" : undefined}
            className={`text-left px-3 py-1.5 rounded-md text-[15px] leading-snug border-l-2 transition-colors duration-150 hover:bg-[var(--fill-soft)] ${
              i === active
                ? "font-[620] text-[var(--text)] border-[var(--night-lit)]"
                : "text-[var(--text-3)] border-transparent hover:text-[var(--text-2)]"
            }`}
          >
            <Sung line={l.line} latin={l.latin} english={english?.[i - waits]} japanese={japanese} />
          </button>
        ))}
      </div>
    </div>
  )
}

function EmptyState({ line, children }: { line?: string; children?: React.ReactNode }) {
  return (
    <div className="lyrics-none flex flex-col items-center justify-center py-20 gap-3 px-5">
      <MicVocal className="h-8 w-8 text-[var(--text-3)]" />
      <p className="text-[15px] text-[var(--text-3)] text-center" role="status">
        {line ?? "No lyrics found for this song."}
      </p>
      {!line && (
        <p className="text-[13px] text-[var(--text-3)] text-center">
          Aurora reads a .lrc file beside the song, then lyrics embedded in its tags
        </p>
      )}
      {children}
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
  const { loaded, lyrics, heldBack, online, looking } = useSongLyrics(songId, open)
  const shown = useSettingsStore((s) => s.showPronunciation)
  const shift = useShift(songId, lyrics)
  const lines = useMemo(() => shiftedBy(withLatin(lyrics?.synced ?? [], lyrics?.latin, shown), shift), [lyrics, shown, shift])
  const sounds = lines.length > 0 ? lyrics?.latin : lyrics?.latin_plain
  const song = useEnglish(lyrics, open)
  const offer = <LyricsOffer lyrics={lyrics} online={online} looking={looking} />

  return (
    <SidePanel
      open={open}
      onClose={onClose}
      label="Lyrics"
      closeLabel="Close lyrics panel"
      head={
        <>
          <MicVocal className="h-4 w-4 flex-shrink-0 text-[var(--text-2)]" strokeWidth={1.5} />
          <h2 className="sec-title flex-none text-[var(--text)]">Lyrics</h2>
          {title && <span className="text-[13px] text-[var(--text-3)] truncate">{title}</span>}
          {lyrics?.source && SOURCE_LABEL[lyrics.source] && (
            <span className="text-[13px] text-[var(--text-3)] flex-shrink-0">· {SOURCE_LABEL[lyrics.source]}</span>
          )}
        </>
      }
    >
      <WordTools sounds={!!sounds} song={song} words={lines.length > 0 || !!lyrics?.plain} timed={lines.length ? songId : undefined} shift={shift} className="mx-3 mb-1" />
      {lines.length > 0 ? (
        <SyncedLyrics lines={lines} english={song.english} seekTo={seekTo} song={songId} shift={shift} />
      ) : (
        <>
          <SteadyBox lines={lyrics} grown={[song.english, shown]} className="relative flex-1 min-h-0 overflow-y-auto [overflow-anchor:none]">
            {songId === undefined ? (
              <EmptyState />
            ) : !loaded ? (
              <p className="text-[15px] text-[var(--text-3)] text-center py-20">Looking for lyrics</p>
            ) : !lyrics ? (
              <p className="text-[15px] text-[var(--text-3)] text-center py-20">Could not load lyrics</p>
            ) : lyrics.plain ? (
              <pre className="px-5 py-5 whitespace-pre-wrap font-sans text-[14px] leading-relaxed text-[var(--text-2)]">
                <PlainLines text={lyrics.plain} latin={shown ? lyrics.latin_plain : null} english={song.english} />
              </pre>
            ) : (
              <EmptyState line={heldBack || lyrics.source ? nothingHere(lyrics, heldBack) : undefined}>
                {!heldBack && offer}
                <NothingHereWays songId={songId} lyrics={lyrics} heldBack={heldBack} />
              </EmptyState>
            )}
          </SteadyBox>
          {lyrics?.plain && <div className="empty:hidden border-t border-[var(--hair)] px-5 py-3">{offer}</div>}
        </>
      )}
    </SidePanel>
  )
}
