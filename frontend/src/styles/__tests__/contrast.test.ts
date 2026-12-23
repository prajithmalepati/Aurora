/// <reference types="node" />
import { readFileSync } from "node:fs"
import path from "node:path"
import { describe, expect, it } from "vitest"

const css = readFileSync(path.resolve(__dirname, "../tokens.css"), "utf8")
const sheet = readFileSync(path.resolve(__dirname, "../../index.css"), "utf8")

function token(name: string): string {
  const match = css.match(new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6})\\b`))
  if (!match) throw new Error(`token --${name} is not a 6-digit hex colour`)
  return match[1]
}

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

/** `color-mix(in oklab, key 42%, white)` for a grey key: oklab lightness is the cube root of luminance. */
const litOfGrey = (key: number) => (0.42 * Math.cbrt(key) + 0.58) ** 3

/** `top` at `alpha` over `bottom`. */
function over(top: string, alpha: number, bottom: string): string {
  const mix = [1, 3, 5].map((i) =>
    Math.round(parseInt(top.slice(i, i + 2), 16) * alpha + parseInt(bottom.slice(i, i + 2), 16) * (1 - alpha)),
  )
  return `#${mix.map((v) => v.toString(16).padStart(2, "0")).join("")}`
}

describe("text contrast", () => {
  it("the main button's label is at least 4.5:1 whatever colour the cover gives the accent", () => {
    expect(sheet).toMatch(/\.btn-go \{\s*background: var\(--night-lit\);\s*color: var\(--on-lit\);/)
    // black is the darkest key there can be
    const onLit = luminance(token("on-lit"))
    expect((litOfGrey(0) + 0.05) / (onLit + 0.05)).toBeGreaterThanOrEqual(4.5)
  })

  for (const text of ["text", "text-2", "text-3"]) {
    for (const surface of ["ground", "panel"]) {
      it(`--${text} is at least 4.5:1 on --${surface}, and on a filled control there`, () => {
        expect(contrast(token(text), token(surface))).toBeGreaterThanOrEqual(4.5)
        expect(contrast(token(text), over("#ffffff", 0.09, token(surface)))).toBeGreaterThanOrEqual(4.5)
      })
    }
  }
})
