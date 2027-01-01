import { useLayoutEffect, useRef } from "react"
import { toast } from "@/lib/toast"
import { useSettingsStore } from "@/stores/settingsStore"
import { LANGUAGE_NAMES, megabytes, useTranslatorStore, type TranslatorLanguage } from "@/stores/translatorStore"
import { FixLyrics } from "./LyricsFix"
import { TimingButton, TimingTools } from "./LyricsTiming"
import { PronunciationButton } from "./Pronunciation"
import { useTiming } from "./timing"
import type { SongEnglish } from "./useEnglish"
import { device } from "@/lib/android"

const WHY = {
  offline: "The download stopped. Check the internet connection.",
  disk_full: "There is not enough room on the disk.",
  damaged: "The download arrived damaged.",
  other: "The download did not work.",
}

/** Asks before the files of a language are downloaded, and shows them coming in. */
export function TranslatorAsk({ file }: { file: TranslatorLanguage }) {
  const { ask, download, remove } = useTranslatorStore.getState()
  const name = LANGUAGE_NAMES[file.id]
  const loading = file.state === "loading"
  const percent = Math.floor(Math.min(1, file.done) * 100)
  const box = useRef<HTMLDivElement>(null)
  const pressed = useRef(false)

  // the pressed button goes with what it stood under: the keyboard stays here
  useLayoutEffect(() => {
    if (pressed.current) box.current?.focus({ preventScroll: true })
    pressed.current = false
  }, [file.state])

  const start = () => {
    pressed.current = true
    void download(file.id)
  }
  const cancel = () => {
    ask(null)
    remove(file.id).catch(() => toast.error("The download could not be stopped"))
  }
  const later = () => {
    ask(null)
    // what did come in would only take up the room that was missing
    if (file.state === "failed" && file.reason === "disk_full") remove(file.id).catch(() => {})
  }
  return (
    <div ref={box} className="translator-ask" role="group" aria-label="Translation" tabIndex={-1}>
      <p role="status">
        {loading ? `Downloading ${name}…`
          : file.state === "failed" ? WHY[file.reason ?? "other"]
          : `To translate ${name}, Aurora downloads ${megabytes(file.download)} once. Nothing is sent.`}
      </p>
      {loading ? (
        <>
          <div className="translator-bar">
            <div role="progressbar" aria-label={`Downloading ${name}`} aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100}>
              <i style={{ transform: `scaleX(${percent / 100})` }} />
            </div>
            <span aria-hidden="true">{percent}%</span>
          </div>
          {/* not where Download was: a double press would stop what it started */}
          <div><button key="cancel" type="button" className="btn-sec btn-sm ml-auto" onClick={cancel}>Cancel</button></div>
        </>
      ) : (
        <div>
          <button key="start" type="button" className="btn-go btn-sm" onClick={start}>{file.state === "failed" ? "Try again" : "Download"}</button>
          <button type="button" className="btn-quiet btn-sm" onClick={later}>Not now</button>
        </div>
      )}
    </div>
  )
}

/** Under or over the words: how they sound, what they say, what is to be known about that, and the way to other ones. */
export function WordTools({ sounds, song, words, timed, shift = 0, className = "" }: {
  sounds: boolean
  song: SongEnglish
  words: boolean
  /** the song, if its words follow it */
  timed?: number
  shift?: number
  className?: string
}) {
  const timing = useTiming(timed)
  const { file, state } = song
  const asking = useTranslatorStore((s) => s.asking !== null && s.asking === file?.id) && file?.state !== "ready"
  const button = useRef<HTMLButtonElement>(null)
  const wasAsking = useRef(asking)

  useLayoutEffect(() => {
    if (wasAsking.current && !asking && document.activeElement === document.body) button.current?.focus({ preventScroll: true })
    wasAsking.current = asking
  }, [asking])

  const { waiting } = song
  if (!sounds && !file && !waiting && !words) return null
  if (timing && timed !== undefined) return <div className={`word-tools ${className}`}><TimingTools song={timed} shift={shift} /></div>
  const press = () => {
    if (file!.state === "ready") useSettingsStore.getState().setShowTranslation(state === "off")
    else useTranslatorStore.getState().ask(asking ? null : file!.id)
  }
  return (
    <div className={`word-tools ${className}`}>
      <div>
        {sounds && <PronunciationButton className="btn-sm" />}
        {/* its place is kept while it is not known yet, so that the words do not move for it */}
        {(file || waiting) && (
          <button ref={button} type="button" className={`btn-quiet btn-sm ${waiting ? "invisible" : ""}`} onClick={press} aria-expanded={!file || file.state === "ready" ? undefined : asking}>
            {state === "off" ? "Show translation" : "Hide translation"}
          </button>
        )}
        {words && <FixLyrics wrong />}
        {timed !== undefined && <TimingButton song={timed} />}
      </div>
      {asking && <TranslatorAsk file={file!} />}
      {(file || waiting) && (
        <div className="translation-note" role="status">
          {state === "working" && !song.english?.some(Boolean) ? "Translating…"
            : state === "failed" ? <>The translation did not work. <button type="button" onClick={song.again}>Try again</button></>
            : song.english?.some(Boolean) ? `Translated on this ${device}. It can be wrong.`
            : state === "done" ? "These words could not be translated." : null}
        </div>
      )}
    </div>
  )
}
