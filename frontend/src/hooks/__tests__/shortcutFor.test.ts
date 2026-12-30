import { describe, expect, it } from "vitest"
import { shortcutCategories, toKeys } from "@/lib/shortcuts"
import { shortcutFor } from "../shortcutFor"

/** A key press as the browser reports it: `key` is what the layout types, `code` is where the key sits. */
const press = (key: string, code: string, mods: Partial<Record<"ctrlKey" | "metaKey" | "shiftKey" | "altKey", boolean>> = {}) => ({
  key,
  code,
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
  altKey: false,
  ...mods,
})

describe("shortcutFor", () => {
  it("? opens the overview although it needs Shift (US Shift+/, German Shift+ß)", () => {
    expect(shortcutFor(press("?", "Slash", { shiftKey: true }))).toBe("help")
    expect(shortcutFor(press("?", "Minus", { shiftKey: true }))).toBe("help")
  })
  it("Ctrl+Shift+F is fullscreen: Shift makes the key a capital F", () => {
    expect(shortcutFor(press("F", "KeyF", { ctrlKey: true, shiftKey: true }))).toBe("fullscreen")
    expect(shortcutFor(press("F", "KeyF", { metaKey: true, shiftKey: true }))).toBe("fullscreen")
  })
  it("Ctrl+F searches, also with Caps Lock on", () => {
    expect(shortcutFor(press("f", "KeyF", { ctrlKey: true }))).toBe("find")
    expect(shortcutFor(press("F", "KeyF", { ctrlKey: true }))).toBe("find")
  })
  it("/ searches on both layouts (German Shift+7), and does not switch to playlist 7", () => {
    expect(shortcutFor(press("/", "Slash"))).toBe("find")
    expect(shortcutFor(press("/", "Digit7", { shiftKey: true }))).toBe("find")
  })
  it("[ and ] change the volume on both layouts (German AltGr+8 and 9)", () => {
    expect(shortcutFor(press("[", "BracketLeft"))).toBe("volume-down")
    expect(shortcutFor(press("]", "BracketRight"))).toBe("volume-up")
    expect(shortcutFor(press("[", "Digit8"))).toBe("volume-down")
    expect(shortcutFor(press("]", "Digit9", { ctrlKey: true, altKey: true }))).toBe("volume-up")
  })
  it("arrows seek, N and P skip", () => {
    expect(shortcutFor(press("ArrowRight", "ArrowRight"))).toBe("forward")
    expect(shortcutFor(press("ArrowLeft", "ArrowLeft"))).toBe("back")
    expect(shortcutFor(press("ArrowLeft", "ArrowLeft", { altKey: true }))).toBeNull()
    expect(shortcutFor(press("n", "KeyN"))).toBe("next")
    expect(shortcutFor(press("p", "KeyP"))).toBe("previous")
  })
  it("with Ctrl or Cmd, only the commands: no letter or digit shortcut behind them", () => {
    for (const mod of ["ctrlKey", "metaKey"] as const) {
      expect(shortcutFor(press("s", "KeyS", { [mod]: true }))).toBeNull()
      expect(shortcutFor(press("r", "KeyR", { [mod]: true }))).toBeNull()
      expect(shortcutFor(press("p", "KeyP", { [mod]: true }))).toBeNull()
      expect(shortcutFor(press("1", "Digit1", { [mod]: true }))).toBeNull()
      expect(shortcutFor(press(" ", "Space", { [mod]: true }))).toBeNull()
    }
  })
  it("AltGr (Ctrl+Alt on Windows) types [ and ], and is no command", () => {
    const altGr = { ctrlKey: true, altKey: true }
    expect(shortcutFor(press("[", "Digit8", altGr))).toBe("volume-down")
    expect(shortcutFor(press("]", "Digit9", altGr))).toBe("volume-up")
    expect(shortcutFor(press("{", "Digit7", altGr))).toBeNull()
  })
  it("reads the typed letter: the French M is where the US ; is", () => {
    expect(shortcutFor(press("m", "Semicolon"))).toBe("mute")
    expect(shortcutFor(press("z", "KeyW"))).toBeNull()
    expect(shortcutFor(press("s", "KeyO"))).toBe("settings")
  })
  it("takes the place of the key on a layout without Latin letters", () => {
    expect(shortcutFor(press("ь", "KeyM"))).toBe("mute")
    expect(shortcutFor(press("т", "KeyN"))).toBe("next")
    expect(shortcutFor(press("а", "KeyF"))).toBe("now-playing")
    expect(shortcutFor(press("а", "KeyF", { ctrlKey: true }))).toBe("find")
  })
  it("keeps the rest", () => {
    expect(shortcutFor(press(" ", "Space"))).toBe("play")
    expect(shortcutFor(press("+", "BracketRight", { ctrlKey: true }))).toBe("zoom-in")
    expect(shortcutFor(press("-", "Slash", { ctrlKey: true }))).toBe("zoom-out")
    expect(shortcutFor(press("0", "Digit0", { ctrlKey: true }))).toBe("zoom-reset")
    expect(shortcutFor(press("3", "Digit3"))).toEqual({ playlist: 2 })
    expect(shortcutFor(press("x", "KeyX"))).toBeNull()
  })
})

describe("with changed keys", () => {
  const changed = { next: "x", mute: "F4", "volume-down": "n", find: "," } as const

  it("the new key acts and the old one is free", () => {
    expect(shortcutFor(press("x", "KeyX"), changed)).toBe("next")
    expect(shortcutFor(press("X", "KeyX", { shiftKey: true }), changed)).toBe("next")
    expect(shortcutFor(press("ч", "KeyX"), changed)).toBe("next")
    expect(shortcutFor(press("n", "KeyN"), changed)).toBe("volume-down")
    expect(shortcutFor(press("m", "KeyM"), changed)).toBeNull()
    expect(shortcutFor(press(",", "Comma"), changed)).toBe("find")
    expect(shortcutFor(press("/", "Slash"), changed)).toBeNull()
  })
  it("F keys act without a modifier only", () => {
    expect(shortcutFor(press("F4", "F4"), changed)).toBe("mute")
    expect(shortcutFor(press("F4", "F4", { altKey: true }), changed)).toBeNull()
    expect(shortcutFor(press("F4", "F4", { shiftKey: true }), changed)).toBeNull()
  })
  it("[ and ] are read by place only while the action has its own key", () => {
    expect(shortcutFor(press("х", "BracketLeft"), {})).toBe("volume-down")
    expect(shortcutFor(press("х", "BracketLeft"), changed)).toBeNull()
    expect(shortcutFor(press("ъ", "BracketRight"), changed)).toBe("volume-up")
  })
  it("the list shows the same keys", () => {
    const rows = shortcutCategories("Ctrl", changed).flatMap((c) => c.shortcuts)
    const keyOf = (id: string) => rows.find((r) => r.id === id)?.keys
    expect([keyOf("next"), keyOf("mute"), keyOf("volume-down"), keyOf("find"), keyOf("previous")]).toEqual(["X", "F4", "N", ",", "P"])
  })
  it("the list names every action once, search with both its keys", () => {
    const rows = shortcutCategories("Ctrl", changed).flatMap((c) => c.shortcuts)
    expect(new Set(rows.map((r) => r.action)).size).toBe(rows.length)
    expect(rows.find((r) => r.id === "find")).toMatchObject({ keys: ",", also: "Ctrl + F" })
  })
  it("a broken stored value means the usual keys", () => {
    for (const broken of [null, 3, "n", [], { next: 5 }, { next: "ab" }, { next: "7" }, { next: "?" }, { next: "p" }, { next: "x", mute: "x" }])
      expect(toKeys(broken)).toEqual({})
    expect(toKeys({ next: "x", nothing: "y" })).toEqual({ next: "x" })
    expect(toKeys({ next: "p", previous: "n" })).toEqual({ next: "p", previous: "n" })
  })
})
