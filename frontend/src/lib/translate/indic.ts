/* What goes into the model for Indian languages, and what comes out of it, as text. */

export type IndicLanguage = "te" | "ta" | "hi"

/** The model's name for each, and where its letters start. */
const LANGUAGES: Record<IndicLanguage, [name: string, block: number]> = {
  te: ["tel_Telu", 0x0c00], ta: ["tam_Taml", 0x0b80], hi: ["hin_Deva", 0x0900],
}

const DEVANAGARI = 0x0900
/** The marks at the end of a sentence stand in the Devanagari block for all scripts. */
const DANDA = [0x64, 0x65]

/** The model reads every script as Devanagari: the blocks have the same letters in the same places. */
export function modelText(line: string, from: IndicLanguage): string {
  const [name, block] = LANGUAGES[from]
  const letters = [...line.normalize("NFC").replace(/\u00ad|\u200c|\u200d|\u2060|\ufeff/g, "").replaceAll("\u200b", " ")].map((c) => {
    const at = c.codePointAt(0)! - block
    return at >= 0 && at < 0x80 && !DANDA.includes(at) ? String.fromCodePoint(DEVANAGARI + at) : c
  })
  return `${name} eng_Latn ${letters.join("").replace(/[.,!?।]/g, " $& ").replace(/\s+/g, " ").trim()}`
}

/** A line of its English as one writes it. A line without any stays one, so that a verse keeps its count. */
export function tidy(line: string): string {
  const text = line
    .replace(/\s+/g, " ")
    .trim()
    .replace(/(?<=\p{L}) ?(['’]) ?(?=(?:s|t|m|d|re|ve|ll)(?!\p{L}))/gu, "$1")
    .replace(/ (?=[.,!?])/g, "")
    .replace(/^([\p{P}\s]*)(\p{Ll})/u, (_, before: string, first: string) => before + first.toUpperCase())
  return text || "-"
}
