import { LineWords } from "./LineWords"
import { hasKana, langOf } from "@/lib/lyrics"
import { useSettingsStore } from "@/stores/settingsStore"

/** A line of the words, and under it how it sounds. Screen readers get the words alone, in their own language. */
export function Sung({ line, latin, japanese }: { line: string; latin?: string | null; japanese: boolean }) {
  const lang = langOf(line, japanese)
  const words = lang ? <span lang={lang}><LineWords line={line} /></span> : <LineWords line={line} />
  if (!latin) return words
  return (
    <>
      {words}
      <span className="latin-line" aria-hidden="true">{latin}</span>
    </>
  )
}

/** Words without times, line by line. */
export function PlainLines({ text, latin }: { text: string; latin: (string | null)[] }) {
  const japanese = hasKana(text)
  return text.split("\n").map((line, i) => (
    <span key={i} className="block min-h-[1lh]">
      <Sung line={line} latin={latin[i]} japanese={japanese} />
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
