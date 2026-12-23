import { describe, expect, it, vi } from "vitest"
import { paletteFor, readPalette, type Palette, landOf, type RGB } from "../palette"

/** A 48×48 RGBA picture painted by a function of the pixel index. */
function picture(paint: (i: number) => [number, number, number]): Uint8ClampedArray {
  const pixels = new Uint8ClampedArray(48 * 48 * 4)
  for (let i = 0; i < 48 * 48; i++) pixels.set([...paint(i), 255], i * 4)
  return pixels
}

const luminance = ([r, g, b]: number[]) => r * 0.2126 + g * 0.7152 + b * 0.0722

function expectValid(p: Palette) {
  expect(p.pal).toHaveLength(5)
  for (const colour of p.pal) {
    expect(colour).toHaveLength(3)
    for (const v of colour) {
      expect(Number.isFinite(v)).toBe(true)
      expect(v).toBeGreaterThanOrEqual(0)
      expect(v).toBeLessThanOrEqual(1)
    }
    // the cap is a soft one: a colour of luminance Y over .36 is scaled by (.36 / Y) ** .6, so none passes .36 ** .6
    expect(luminance(colour)).toBeLessThanOrEqual(0.36 ** 0.6)
  }
  expect(Math.max(...p.c1)).toBeCloseTo(1)
  expect(Math.max(...p.c2)).toBeCloseTo(1)
}

describe("readPalette", () => {
  it("leads with red for a red cover", () => {
    const p = readPalette(picture(() => [210, 30, 30]))
    expect(p.grey).toBe(false)
    expectValid(p)
    const [r, g, b] = p.pal[0]
    expect(r).toBeGreaterThan(g * 2)
    expect(r).toBeGreaterThan(b * 2)
  })

  it("calls a greyscale cover grey", () => {
    const p = readPalette(picture((i) => [i % 256, i % 256, i % 256]))
    expect(p.grey).toBe(true)
    expect(p.hue).toBe(99)
    expectValid(p)
  })

  it("copes with a black cover, a white one and noise", () => {
    expectValid(readPalette(picture(() => [0, 0, 0])))
    expectValid(readPalette(picture(() => [255, 255, 255])))
    expectValid(readPalette(picture((i) => [(i * 7) % 256, (i * 13) % 256, (i * 29) % 256])))
  })

})

describe("paletteFor", () => {
  it("loads a url once, and keeps at most 600", async () => {
    let loads = 0
    class FakeImage {
      crossOrigin = ""
      onload: () => void = () => {}
      onerror: () => void = () => {}
      set src(url: string) {
        loads++
        queueMicrotask(url.endsWith("bad") ? this.onerror : this.onload)
      }
    }
    const context = { drawImage: () => {}, getImageData: () => ({ data: picture(() => [20, 200, 60]) }) }
    vi.stubGlobal("Image", FakeImage)
    vi.stubGlobal("document", { createElement: () => ({ getContext: () => context }) })

    expect(await paletteFor("a")).toBe(await paletteFor("a"))
    expect(loads).toBe(1)

    await expect(paletteFor("bad")).rejects.toThrow()
    await expect(paletteFor("bad")).rejects.toThrow()
    expect(loads).toBe(3)

    for (let i = 0; i < 600; i++) await paletteFor(`cover-${i}`)
    loads = 0
    await paletteFor("a")
    expect(loads).toBe(1)
    vi.unstubAllGlobals()
  })
})

describe("the land under a list", () => {
  it("is dark and even, tinted a little by the sky", () => {
    const red = landOf(Array.from({ length: 5 }, (): RGB => [0.8, 0.02, 0.02]))
    const blue = landOf(Array.from({ length: 5 }, (): RGB => [0.02, 0.02, 0.8]))
    expect(Math.max(...red, ...blue)).toBeLessThan(32)
    expect(red[0]).toBeGreaterThan(red[2])
    expect(blue[2]).toBeGreaterThan(blue[0])
    expect([...red, ...blue].every(Number.isInteger)).toBe(true)
  })
})
