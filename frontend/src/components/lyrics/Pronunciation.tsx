import { LineWords } from "./LineWords"
import { hasKana, hasWords, langOf } from "@/lib/lyrics"
import { useSettingsStore } from "@/stores/settingsStore"
import type { English } from "@/stores/translationStore"
import type { Lyrics } from "@/types/lyrics"

interface Under { latin?: string | null; english?: string | null }

/** A line of the words, and under it how it sounds and what it says. Screen readers get the words in their own language,
    and the English. */
export function Sung({ line, latin, english, japanese }: { line: string; japanese: boolean } & Under) {
  const lang = langOf(line, japanese)
  const words = lang ? <span lang={lang}><LineWords line={line} /></span> : <LineWords line={line} />
  if (!latin && !english) return words
  return (
    <>
      {words}
      {latin && <span className="latin-line" aria-hidden="true">{latin}</span>}
      {english && <span className="english-line" lang="en">{english}</span>}
    </>
  )
}

/** Words without times, line by line. What has no words, such as the gap between two verses, stays as it is. */
export function PlainLines({ text, latin, english }: { text: string; latin?: Lyrics["latin_plain"]; english?: English }) {
  const japanese = hasKana(text)
  return text.split("\n").map((line, i) => (
    <span key={i} className="block min-h-[1lh]" data-line="">
      {hasWords(line) ? <Sung line={line} latin={latin?.[i]} english={english?.[i]} japanese={japanese} /> : line}
    </span>
  ))
}

/** One choice for every song. */
export function PronunciationButton({ className = "" }: { className?: string }) {
  const shown = useSettingsStore((s) => s.showPronunciation)
  return (
    <button type="button" className={`btn-quiet ${className}`} onClick={() => useSettingsStore.getState().setShowPronunciation(!shown)}>
      {shown ? "Hide pronunciation" : "Show pronunciation"}
    </button>
  )
}
