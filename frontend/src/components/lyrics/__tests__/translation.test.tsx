import { describe, expect, it, vi } from "vitest"
import { renderToStaticMarkup } from "react-dom/server"
import { SkyLines } from "@/components/player/SkyLyrics"
import type { TranslatorLanguage } from "@/stores/translatorStore"
import { PlainLines, Sung } from "../Pronunciation"
import { TranslatorAsk, WordTools } from "../Translation"
import type { SongEnglish } from "../useEnglish"
import { shiftAt, stoodAt } from "../useSteady"

// the stores read what was kept as they are loaded
vi.hoisted(() => vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {} }))

const file: TranslatorLanguage = { id: "ja", download: 51_594_117, size: 75_255_499, here: 0, state: "absent", done: 0 }
const ask = (more: Partial<TranslatorLanguage>) => renderToStaticMarkup(<TranslatorAsk file={{ ...file, ...more }} />)
const tools = (more: Partial<SongEnglish>, sounds = false) =>
  renderToStaticMarkup(<WordTools words={false} sounds={sounds} song={{ file, waiting: false, english: undefined, state: "off", again: () => {}, ...more }} />)

describe("what a line says in English", () => {
  it("stands under how it sounds, and is read as English", () => {
    expect(renderToStaticMarkup(<Sung line="紙の舟" latin="kami no fune" english="A paper boat" japanese />)).toBe(
      '<span lang="ja">紙の舟</span><span class="latin-line" aria-hidden="true">kami no fune</span><span class="english-line" lang="en">A paper boat</span>')
  })
  it("stands under its own line when a wait comes first", () => {
    const html = renderToStaticMarkup(<SkyLines lines={[{ t_ms: 9000, line: "紙の舟" }, { t_ms: 12000, line: "la la" }]} english={["A paper boat", null]} />)
    expect(html).toContain('紙の舟</span><span class="english-line" lang="en">A paper boat</span></button>')
    expect(html.match(/english-line/g)).toHaveLength(1)
  })
  it("stands under words without times", () => {
    const html = renderToStaticMarkup(<PlainLines text={"紙の舟\n\n青い傘"} english={["A paper boat", null, "A blue umbrella"]} />)
    expect(html).toContain('青い傘</span><span class="english-line" lang="en">A blue umbrella</span>')
  })
  it("words without times have no note sign in the gap between two verses", () => {
    const html = renderToStaticMarkup(<PlainLines text={"One line\n\n* * *\nAnother"} />)
    expect(html.replace(/<span[^>]*>|<\/span>/g, "|")).toBe("|One line||||* * *||Another|")
  })
})

describe("beside the words", () => {
  it("there is nothing for a song that needs nothing", () => {
    expect(tools({ file: undefined })).toBe("")
  })
  it("the button's place is kept until it is known whether there is one", () => {
    expect(tools({ file: undefined, waiting: true })).toMatch(/invisible"[^>]*>Show translation<\/button>/)
  })
  it("stands one button for each, saying what a press does", () => {
    expect(tools({}, true)).toMatch(/Show pronunciation<\/button>.*Show translation<\/button>/)
    expect(tools({ file: undefined }, true)).not.toContain("translation")
    expect(tools({ state: "done", english: ["A paper boat"] })).toContain("Hide translation</button>")
  })
  it("stands once that it can be wrong, as soon as there is English", () => {
    const note = "Translated on this computer. It can be wrong."
    expect(tools({})).not.toContain(note)
    expect(tools({ state: "working", english: [null, null] })).toContain("Translating…")
    expect(tools({ state: "working", english: ["A paper boat", null] })).toContain(note)
  })
  it("stands when it did not work, with a way on", () => {
    expect(tools({ state: "failed" })).toMatch(/The translation did not work\. <button type="button">Try again<\/button>/)
    expect(tools({ state: "done", english: [null] })).toContain("These words could not be translated.")
  })
})

describe("the download", () => {
  it("is asked for with its size, and says that nothing is sent", () => {
    const html = ask({})
    expect(html).toContain("To translate Japanese, Aurora downloads 52\u00a0MB once. Nothing is sent.")
    expect(html).toMatch(/Download<\/button>.*Not now<\/button>/)
    expect(ask({ id: "indic", download: 210_156_529 })).toContain("To translate Telugu, Hindi and Tamil, Aurora downloads 210\u00a0MB once. Nothing is sent.")
  })
  it("shows how far it is, and can be stopped", () => {
    const html = ask({ state: "loading", done: 0.468 })
    expect(html).toContain('aria-valuenow="46"')
    expect(html).toContain("Cancel</button>")
  })
  it("says in plain words why it did not work", () => {
    expect(ask({ state: "failed", reason: "offline" })).toContain("The download stopped. Check the internet connection.")
    expect(ask({ state: "failed", reason: "disk_full" })).toContain("There is not enough room on the disk.")
    expect(ask({ state: "failed", reason: "damaged" })).toContain("The download arrived damaged.")
    expect(ask({ state: "failed" })).toMatch(/The download did not work\..*Try again<\/button>/)
  })
})

describe("the view, when English comes in above it", () => {
  it("moves by as much as the line at its top", () => {
    expect(shiftAt([0, 40, 80, 120], [0, 60, 120, 180], 85)).toBe(40)
    expect(shiftAt([8, 40, 80], [8, 60, 120], 0)).toBe(0)
    expect(shiftAt([0, 40], [0, 40, 80], 50)).toBe(0)
  })
  it("a view that its shorter lines pushed up is known to have stood further down", () => {
    expect(stoodAt({ scrollTop: 700, scrollHeight: 1200, clientHeight: 500 }, 1500)).toBe(1500)
    expect(stoodAt({ scrollTop: 300, scrollHeight: 1200, clientHeight: 500 }, 1500)).toBe(300)
    expect(stoodAt({ scrollTop: 700, scrollHeight: 1200, clientHeight: 500 }, 200)).toBe(700)
  })
})
