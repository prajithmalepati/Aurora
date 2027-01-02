/* Lyrics on the song page: they stand in the sky, and the cover steps aside for them. */
import { useEffect, useMemo, useRef } from "react"
import { NothingHereWays } from "@/components/lyrics/LyricsFix"
import { LyricsOffer } from "@/components/lyrics/LyricsOffer"
import { PlainLines, Sung } from "@/components/lyrics/Pronunciation"
import { singNow, useShift, useTiming } from "@/components/lyrics/timing"
import { nothingHere } from "@/components/lyrics/say"
import { SteadyBox } from "@/components/lyrics/SteadyBox"
import { WordTools } from "@/components/lyrics/Translation"
import { useEnglish } from "@/components/lyrics/useEnglish"
import { useFollow } from "@/components/lyrics/useFollow"
import { useSongLyrics } from "@/components/lyrics/useSongLyrics"
import { activeLineIndex, hasKana, hasWords, shiftedBy, withLatin, withWaits } from "@/lib/lyrics"
import { requestSeek } from "@/lib/seekBridge"
import { stage } from "@/night/appStage"
import { useStage } from "@/night/stage"
import { usePhone } from "@/lib/phone"
import { usePanelStore } from "@/stores/panelStore"
import { usePlayerStore } from "@/stores/playerStore"
import { useSettingsStore } from "@/stores/settingsStore"
import type { English } from "@/stores/translationStore"
import type { LyricLine } from "@/types/lyrics"

const NO_LINES: LyricLine[] = []

export function SkyLyrics({ songId }: { songId: number }) {
  const lifted = useStage((s) => s.lifted)
  const open = usePanelStore((s) => s.open === "lyrics") && lifted
  const { loaded, lyrics, heldBack, online, looking } = useSongLyrics(songId, open)
  const shown = useSettingsStore((s) => s.showPronunciation)
  const shift = useShift(songId, lyrics)
  const lines = useMemo(() => shiftedBy(withLatin(lyrics?.synced || NO_LINES, lyrics?.latin, shown), shift), [lyrics, shown, shift])
  const sounds = lines.length > 0 ? lyrics?.latin : lyrics?.latin_plain

  const song = useEnglish(lyrics, open)

  // an upright phone has no room beside the cover: the words lie over it
  const over = usePhone() === "tall"
  useEffect(() => stage.setAside(open && !over), [open, over])

  const words = lyrics?.plain
  const offer = <LyricsOffer lyrics={lyrics} online={online} looking={looking} />
  return (
    <div className="sky-lyrics" inert={!open} aria-label="Lyrics">
      <div className="sky-page">
        {lines.length > 0 ? (
          <SkyLines lines={lines} english={song.english} song={songId} shift={shift} />
        ) : (
          <SteadyBox lines={lyrics} grown={[song.english, shown]} className="sky-words" data-words={words ? "" : undefined} tabIndex={words ? 0 : undefined}>
            {words ? <p><PlainLines text={words} latin={shown ? lyrics?.latin_plain : null} english={song.english} /></p> : <p role="status">{loaded ? nothingHere(lyrics, heldBack) : "Looking for the words…"}</p>}
            {loaded && !words && !heldBack && offer}
            {loaded && !words && <NothingHereWays songId={songId} lyrics={lyrics} heldBack={heldBack} />}
          </SteadyBox>
        )}
      </div>
      {words && lines.length === 0 && offer}
      <WordTools sounds={!!sounds} song={song} words={lines.length > 0 || !!words} timed={lines.length ? songId : undefined} shift={shift} className="sky-sound" />
    </div>
  )
}

/** `song`: whose they are; `shift`: how far they were moved. */
export function SkyLines({ lines: sung, english, song, shift = 0 }: { lines: LyricLine[]; english?: English; song?: number; shift?: number }) {
  const timing = useTiming(song)
  const lines = useMemo(() => withWaits(sung), [sung])
  const japanese = useMemo(() => sung.some((l) => hasKana(l.line)), [sung])
  const box = useRef<HTMLDivElement>(null)
  const active = usePlayerStore((s) => activeLineIndex(lines, s.seek))
  // the line being sung stands a little above the middle
  const { release, scrolledByHand } = useFollow(box, active, lines, 0.44, english)
  // a wait stands before the first line
  const waits = lines.length - sung.length
  return (
    <div ref={box} className="sky-lines" {...scrolledByHand}>
      <div>
        {lines.map((l, i) => (
          <button key={i} data-far={Math.min(4, Math.abs(i - Math.max(0, active)))} aria-current={i === active || undefined}
            onClick={() => {
              release()
              if (!timing || song === undefined) requestSeek(Math.max(0, l.t_ms) / 1000)
              else if (hasWords(l.line)) singNow(song, l.t_ms, shift)
            }}>
            <Sung line={l.line} latin={l.latin} english={english?.[i - waits]} japanese={japanese} />
          </button>
        ))}
      </div>
    </div>
  )
}
