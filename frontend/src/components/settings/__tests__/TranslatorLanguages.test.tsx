import { renderToStaticMarkup } from "react-dom/server"
import { expect, it, vi } from "vitest"
import type { TranslatorLanguage } from "@/stores/translatorStore"

// the stores read what was kept as they are loaded
vi.hoisted(() => vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {} }))
const { TranslatorLanguages } = await import("../TranslatorLanguages")

const file: TranslatorLanguage = { id: "ja", download: 51_594_117, size: 75_255_499, here: 75_255_499, state: "ready", done: 1 }
const text = (language: TranslatorLanguage) =>
  renderToStaticMarkup(<TranslatorLanguages languages={[language]} />).replace(/<[^>]+>/g, "|").replace(/\|+/g, "|")

it("a language is listed with what it takes up, also when its download did not get to its end", () => {
  expect(text(file)).toBe("|Japanese|75\u00a0MB|Remove|")
  expect(text({ ...file, state: "absent", here: 23_600_000 })).toBe("|Japanese|Download not finished, 24\u00a0MB|Remove|")
})
