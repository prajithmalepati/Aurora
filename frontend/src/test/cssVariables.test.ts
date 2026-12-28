// @vitest-environment node
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { expect, it } from "vitest"

/** Set by Base UI on its popups. */
const FROM_BASE_UI = ["--anchor-width", "--available-height", "--available-width", "--transform-origin"]

const root = join(import.meta.dirname, "..")
const files = readdirSync(root, { recursive: true, encoding: "utf8" })
  .filter((file) => /\.(css|tsx?)$/.test(file) && !file.includes("__tests__") && !/\.test\./.test(file))
  .map((file) => ({ file: file.replaceAll("\\", "/"), text: readFileSync(join(root, file), "utf8") }))
const theme = readFileSync(join(root, "../node_modules/tailwindcss/theme.css"), "utf8")

it("every CSS variable that is used without a fallback is set somewhere", () => {
  const set = new Set(FROM_BASE_UI)
  for (const text of [theme, ...files.map((f) => f.text)]) {
    // `--x: 1`, `"--x": 1`, `["--x" as string]: 1`, `@property --x {`, `[--x:1]`, and `setProperty("--x", 1)`
    for (const [, name] of text.matchAll(/(--[\w-]+)["'`]?(?: as \w+)?\]?\s*[:{]/g)) set.add(name)
    for (const [, name] of text.matchAll(/setProperty\(\s*["'`](--[\w-]+)/g)) set.add(name)
  }
  const lost = files.flatMap(({ file, text }) =>
    [...text.matchAll(/(?:var\(\s*|[\w-]-\()(--[\w-]+)\s*\)/g)].filter(([, name]) => !set.has(name)).map(([, name]) => `${file}: ${name}`))
  expect(lost, "A rule with an unknown variable is dropped without a word: set it in index.css, or give a fallback").toEqual([])
})
