import { describe, expect, it, vi } from "vitest"
import { renderToStaticMarkup } from "react-dom/server"
import { SkyLines } from "@/components/player/SkyLyrics"
import { langOf, withLatin } from "@/lib/lyrics"
import { PronunciationButton, Sung } from "../Pronunciation"

// the stores read what was kept as they are loaded
vi.hoisted(() => vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {} }))

const lines = [{ t_ms: 0, line: "これは紙の舟です" }, { t_ms: 4000, line: "go by" }]
const latin = ["kore wa kami no fune desu", null]

describe("how the words sound", () => {
  it("stands under its line only while it is shown", () => {
    expect(withLatin(lines, latin, true)).toEqual([{ ...lines[0], latin: latin[0] }, lines[1]])
    expect(withLatin(lines, latin, false)).toBe(lines)
    expect(withLatin(lines, null, true)).toBe(lines)
  })
  it("is hidden from screen readers, which get the original with its language", () => {
    const html = renderToStaticMarkup(<Sung line={lines[0].line} latin={latin[0]} japanese />)
    expect(html).toBe('<span lang="ja">これは紙の舟です</span><span class="latin-line" aria-hidden="true">kore wa kami no fune desu</span>')
  })
  it("lights with its line: both are the one line's button", () => {
    const html = renderToStaticMarkup(<SkyLines lines={withLatin(lines, latin, true)} />)
    expect(html).toMatch(/aria-current="true"[^>]*><span lang="ja">これは紙の舟です<\/span><span class="latin-line"/)
    expect(html).toMatch(/<button[^>]*>go by<\/button>/)
  })
  it("names the language by the letters", () => {
    expect(langOf("紙の舟", true)).toBe("ja")
    expect(langOf("纸船", false)).toBe("zh")
    expect(langOf("종이배", false)).toBe("ko")
    expect(langOf("కాగితం పడవ", false)).toBe("te")
    expect(langOf("காகிதம்", false)).toBe("ta")
    expect(langOf("कागज़ की नाव", false)).toBe("hi")
    expect(langOf("бумажный кораблик", false)).toBe("ru")
    expect(langOf("paper boats", false)).toBeUndefined()
  })
  it("has a button that says what a press does", () => {
    expect(renderToStaticMarkup(<PronunciationButton />)).toContain(">Show pronunciation</button>")
  })
})
