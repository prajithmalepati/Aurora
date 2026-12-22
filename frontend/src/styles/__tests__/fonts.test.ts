/// <reference types="node" />
import { readFileSync } from "node:fs"
import path from "node:path"
import { describe, expect, it } from "vitest"

const src = path.resolve(__dirname, "../..")
const modules = path.resolve(src, "../node_modules")
const read = (file: string) => readFileSync(path.join(src, file), "utf8").replace(/\/\*[\s\S]*?\*\//g, "")
const sheets = [read("index.css"), read("styles/tokens.css")]

const registered = new Set<string>()
for (const css of sheets) {
  for (const [, spec] of css.matchAll(/@import\s+['"](@fontsource[^'"]+)['"]/g)) {
    const file = spec.endsWith(".css") ? spec : `${spec}/index.css`
    for (const [, family] of readFileSync(path.join(modules, file), "utf8").matchAll(/font-family:\s*'([^']+)'/g)) {
      registered.add(family)
    }
  }
}

// "Geist Variable" and "Geist" are the same bundled font.
const base = (family: string) => family.replace(/ Variable$/, "")
const bundled = new Set([...registered].map(base))

const stacks = sheets.flatMap((css) =>
  [...css.matchAll(/(?:font-family|--font-[\w-]+):\s*([^;]+);/g)].map(([, value]) =>
    value.split(",").map((name) => name.trim().replace(/^['"]|['"]$/g, "")),
  ),
)

describe("bundled fonts", () => {
  it("imports the four bundled families", () => {
    expect([...bundled].sort()).toEqual(["Fraunces", "Geist", "Inter", "JetBrains Mono"])
  })

  it("asks for a registered name before any unregistered alias", () => {
    const broken = stacks.filter((stack) => {
      const first = stack.find((name) => bundled.has(base(name)))
      return first !== undefined && !registered.has(first)
    })
    expect(broken).toEqual([])
  })

  it("loads Inter with its optical sizes", () => {
    expect(sheets.join("")).toContain("@fontsource-variable/inter/opsz.css")
  })

  it("loads Fraunces italic", () => {
    const italic = sheets.join("").includes("@fontsource-variable/fraunces/full-italic.css")
    expect(italic).toBe(true)
  })
})
