import { describe, expect, it, vi } from "vitest"
import { renderToStaticMarkup } from "react-dom/server"
import { differs, resetAll, type Setting } from "../setting"
import { SettingRow } from "../SettingRow"

const row = (more: Partial<Setting>): Setting => ({ id: "a", group: "playback", name: "Keep playing", ...more })

describe("a changed setting", () => {
  it("has nothing to reset while it is as it came", () => {
    expect(differs(5, 5, () => {})).toEqual({})
  })

  it("goes back to how it came, and back again", () => {
    let value = 8
    const s = differs(value, 5, (v: number) => void (value = v))
    s.reset!()
    expect(value).toBe(5)
    s.restore!()
    expect(value).toBe(8)
  })

  it("is reset together with the others of its group, and one Undo brings all of them back", () => {
    const values: Record<string, unknown> = { length: 8, keep: false }
    const changed = (key: string, usual: unknown) => differs(values[key], usual, (v) => void (values[key] = v))
    const undo = resetAll([row(changed("length", 5)), row({}), row(changed("keep", true))])
    expect(values).toEqual({ length: 5, keep: true })
    undo()
    expect(values).toEqual({ length: 8, keep: false })
  })

  it("offers Reset beside its name, so the control stays where it is", () => {
    const html = renderToStaticMarkup(<SettingRow setting={row({ reset: vi.fn(), control: <i data-control="" /> })} />)
    const [text, side] = html.split('class="set-side"')
    expect(text).toContain('aria-label="Reset Keep playing"')
    expect(side).not.toContain("Reset")
  })
})
