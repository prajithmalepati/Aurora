import { beforeEach, describe, expect, it, vi } from "vitest"
import type { ReactNode } from "react"
import { act, draw, takeDown } from "@/test/miniDom"
import { useSettingsStore } from "@/stores/settingsStore"
import { KeyboardShortcutsOverlay } from "../KeyboardShortcutsOverlay"

vi.mock("@/components/ui/dialog", () => {
  const through = ({ children }: { children: ReactNode }) => <div>{children}</div>
  return { Dialog: through, DialogContent: through, DialogHeader: through, DialogTitle: through, DialogDescription: through }
})

const heard = new Map<string, (e: unknown) => void>()
Object.assign(globalThis, {
  addEventListener: (type: string, listener: (e: unknown) => void) => heard.set(type, listener),
  removeEventListener: (type: string) => heard.delete(type),
})

const keys = () => useSettingsStore.getState().shortcutKeys
const focus = () => {}
const pointer = { currentTarget: { focus } }

/** A key press while the overview waits; says whether it was kept from everyone else. */
async function type(key: string, code = `Key${key.toUpperCase()}`, more: object = {}) {
  const stopPropagation = vi.fn()
  const listener = heard.get("keydown")
  await act(async () => listener?.({ key, code, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, preventDefault() {}, stopPropagation, ...more }))
  return stopPropagation.mock.calls.length > 0
}

async function overview() {
  const page = await draw(<KeyboardShortcutsOverlay open onOpenChange={() => {}} />)
  const change = (action: string) => page.press(`Change the key for ${action}`, pointer)
  return { ...page, change }
}

beforeEach(async () => {
  await takeDown()
  heard.clear()
  useSettingsStore.getState().setShortcutKeys({})
})

describe("changing a key in the overview", () => {
  it("takes the next key, and no shortcut acts meanwhile", async () => {
    const page = await overview()
    await page.change("Next song")
    expect(page.text()).toContain("Press a key")
    expect(await type("Shift", "ShiftLeft")).toBe(false)
    expect(await type("x")).toBe(true)
    expect(keys()).toEqual({ next: "x" })
    expect(page.text()).toContain("Next song is now X.")
    expect(heard.has("keydown")).toBe(false)
  })

  it("changes the key for search and still shows Ctrl+F beside it", async () => {
    const page = await overview()
    await page.change("Search in Mix")
    await type("x")
    expect(keys()).toEqual({ find: "x" })
    expect(page.text()).toMatch(/Search in MixXor(Ctrl|⌘)\+F/)
  })

  it("Escape leaves it as it was, and stays in the overview", async () => {
    const page = await overview()
    await page.change("Next song")
    expect(await type("Escape", "Escape")).toBe(true)
    expect(keys()).toEqual({})
    expect(page.text()).not.toContain("Press a key")
  })

  it("a click elsewhere leaves it as it was", async () => {
    const page = await overview()
    await page.change("Next song")
    await act(async () => heard.get("click")?.({ target: { closest: () => null }, stopPropagation() {}, preventDefault() {} }))
    expect(page.text()).not.toContain("Press a key")
    expect(keys()).toEqual({})
  })

  it("says whose a key in use is, and swaps on request", async () => {
    const page = await overview()
    await page.change("Previous song")
    await type("n")
    expect(keys()).toEqual({})
    expect(page.text()).toContain("N is Next song.")
    await page.press("Use it here")
    expect(keys()).toEqual({ previous: "n", next: "p" })
    expect(page.text()).not.toContain("Use it here")
  })

  it.each([
    [" ", "Space", "Space always plays and pauses."],
    ["7", "Digit7", "That key is taken."],
    ["é", "Digit2", "That key is taken."],
    ["?", "Slash", "That key is taken."],
    ["Enter", "Enter", "That key is taken."],
    ["ArrowUp", "ArrowUp", "That key is taken."],
    ["Tab", "Tab", "That key is taken."],
  ])("refuses a fixed key (%s)", async (key, code, said) => {
    const page = await overview()
    await page.change("Mute / Unmute")
    await type(key, code)
    expect(page.text()).toContain(said)
    expect(keys()).toEqual({})
  })

  it("refuses a key with Ctrl, and takes F keys, AltGr characters and letters of other layouts by place", async () => {
    const page = await overview()
    await page.change("Mute / Unmute")
    await type("x", "KeyX", { ctrlKey: true })
    expect(keys()).toEqual({})
    await page.change("Mute / Unmute")
    await type("F4", "F4")
    await page.change("Next song")
    await type("{", "Digit7", { getModifierState: (m: string) => m === "AltGraph" })
    await page.change("Previous song")
    await type("ч", "KeyX")
    expect(keys()).toEqual({ mute: "F4", next: "{", previous: "x" })
  })

  it("offers to reset only when something differs", async () => {
    const page = await overview()
    expect(page.button("Reset keys")).toBeUndefined()
    await page.change("Next song")
    await type("x")
    await page.press("Reset keys")
    expect(keys()).toEqual({})
    expect(page.button("Reset keys")).toBeUndefined()
  })
})
