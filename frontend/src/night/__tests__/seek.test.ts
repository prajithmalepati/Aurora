import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { keySeek, wheelSeek } from "../seek"
import { SeekString } from "../SeekString"

describe("keySeek", () => {
  it("moves 5 s with the arrows and stays in the song", () => {
    expect(keySeek("ArrowRight", 20, 100)).toBe(25)
    expect(keySeek("ArrowLeft", 3, 100)).toBe(0)
    expect(keySeek("ArrowUp", 98, 100)).toBe(100)
    expect(keySeek("ArrowDown", 20, 100)).toBe(15)
    expect(keySeek("Home", 20, 100)).toBeNull()
  })
})

describe("wheelSeek", () => {
  it("moves 5 s, or 30 s with Ctrl, forwards when the wheel goes down", () => {
    expect(wheelSeek(120, false, 40, 100)).toBe(45)
    expect(wheelSeek(-3, false, 40, 100)).toBe(35)
    expect(wheelSeek(120, true, 90, 100)).toBe(100)
    expect(wheelSeek(-120, true, 40, 100)).toBe(10)
    expect(wheelSeek(0, false, 40, 100)).toBeNull()
    expect(wheelSeek(120, false, 0, 0)).toBeNull()
  })
})

describe("SeekString", () => {
  const props = { position: 30, duration: 200, playing: false, onSeek: () => {} }
  const render = (more: object = {}) => renderToStaticMarkup(createElement(SeekString, { ...props, ...more }))

  it("is a range input named Seek over a canvas that is hidden from readers", () => {
    const html = render()
    expect(html).toContain('type="range"')
    expect(html).toContain('aria-label="Seek"')
    expect(html).toContain('max="200"')
    expect(html).toContain('<canvas aria-hidden="true">')
  })

  it("shows where the trim starts and ends, and says when it is buffering", () => {
    const html = render({ trimStart: 20, trimEnd: 150, buffering: true })
    expect(html).toContain("left:10%")
    expect(html).toContain("left:75%")
    expect(html).toContain('aria-busy="true"')
    expect(render()).not.toContain("night-seek-notch")
  })
})
