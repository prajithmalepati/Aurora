/// <reference types="node" />
import { readFileSync } from "node:fs"
import path from "node:path"
import { describe, expect, it } from "vitest"

const css = readFileSync(path.resolve(__dirname, "../../index.css"), "utf8")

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

describe("text contrast", () => {
  it("the primary button label is at least 4.5:1 on its accent fill", () => {
    expect(css).toMatch(/\.aurora-btn-loud-primary \{\s*background: var\(--aurora-accent-interactive\);/)
    expect(contrast(token("aurora-slate"), token("aurora-accent-interactive"))).toBeGreaterThanOrEqual(4.5)
  })

  for (const text of ["aurora-text-secondary", "aurora-text-tertiary"]) {
    for (const level of [0, 1, 2, 3]) {
      it(`--${text} is at least 4.5:1 on surface-${level}`, () => {
        expect(contrast(token(text), token(`aurora-surface-${level}`))).toBeGreaterThanOrEqual(4.5)
      })
    }
  }
})
