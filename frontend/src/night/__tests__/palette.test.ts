import { describe, expect, it, vi } from "vitest"
import { paletteFor, readPalette, type Palette, landOf, litOf, type RGB } from "../palette"
import { rgb } from "../ink"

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

  it("sees no colour in grey: every plain grey cover gets the same cool silver", () => {
    for (const v of [60, 128, 190, 255]) {
      const [r, , b] = readPalette(picture(() => [v, v, v])).c1
      expect(b).toBeGreaterThan(r)
    }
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

describe("the buttons' colour", () => {
  const linear = (v: number) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)
  const lum = (c: RGB) => luminance(c.map(linear))
  const contrast = (a: RGB, b: RGB) => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05)
  const oklch = (c: RGB) => {
    const [r, g, b] = c.map(linear)
    const [l, m, s] = [
      Math.cbrt(0.4122 * r + 0.5363 * g + 0.0515 * b),
      Math.cbrt(0.2119 * r + 0.6807 * g + 0.1074 * b),
      Math.cbrt(0.0883 * r + 0.2817 * g + 0.63 * b),
    ]
    const A = 1.978 * l - 2.4286 * m + 0.4506 * s
    const B = 0.0259 * l + 0.7828 * m - 0.8087 * s
    return { L: 0.2105 * l + 0.7936 * m - 0.0041 * s, C: Math.hypot(A, B), h: (Math.atan2(B, A) * 180) / Math.PI }
  }
  const onLit: RGB = [10, 11, 16]
  const panel: RGB = [20, 22, 29]
  const plain: [string, RGB][] = [
    ["red", [255, 0, 0]], ["orange", [255, 122, 0]], ["yellow", [255, 255, 0]], ["green", [0, 255, 0]],
    ["cyan", [0, 255, 255]], ["blue", [0, 0, 255]], ["magenta", [255, 0, 255]],
  ]

  for (const [name, key] of plain) {
    it(`keeps ${name} ${name}, light enough to write on`, () => {
      const lit = litOf(key)
      const [was, is] = [oklch(key), oklch(lit)]
      expect(Math.abs(((is.h - was.h + 540) % 360) - 180)).toBeLessThanOrEqual(6)
      expect(contrast(lit, onLit)).toBeGreaterThanOrEqual(7)
      // lighter only if black writing needed it, and far more colour than the old 42 % with white
      expect(is.L).toBeLessThanOrEqual(Math.max(was.L, 0.71) + 0.02)
      expect(is.C).toBeGreaterThan(was.C * 0.5)
      // as words on the dark ground, also on a row tinted with it
      const tinted = lit.map((v, i) => Math.round(v * 0.1 + panel[i] * 0.9)) as RGB
      expect(contrast(lit, tinted)).toBeGreaterThanOrEqual(4.5)
    })
  }
  it("leaves grey grey", () => {
    const grey = litOf([128, 128, 128])
    expect(Math.max(...grey) - Math.min(...grey)).toBeLessThanOrEqual(1)
    expect(contrast(grey, onLit)).toBeGreaterThanOrEqual(7)
  })
  it("keeps the buttons of a black and white cover silver", () => {
    const { c1 } = readPalette(picture((i) => [i % 256, i % 256, i % 256]))
    const lit = litOf(rgb(c1).match(/\d+/g)!.map(Number) as RGB)
    expect(oklch(lit).C).toBeLessThan(0.035)
    expect(oklch(lit).L).toBeGreaterThan(0.93)
  })
  it("passes from one colour to the next without a leap", () => {
    let was = litOf([255, 122, 0])
    for (let i = 1; i <= 100; i++) {
      const is = litOf([255 - (255 - 0) * (i / 100), 122 + 8 * (i / 100), 255 * (i / 100)].map(Math.round) as RGB)
      expect(Math.max(...is.map((v, c) => Math.abs(v - was[c])))).toBeLessThan(32)
      was = is
    }
  })
})
