import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

const root = join(dirname(fileURLToPath(import.meta.url)), "../..")
const files = [
  "frontend/package.json", "frontend/package-lock.json",
  "frontend/src-tauri/Cargo.toml", "frontend/src-tauri/Cargo.lock", "frontend/src-tauri/tauri.conf.json",
]
const { version } = JSON.parse(readFileSync(join(root, files[0]), "utf8"))
const run = (cwd, tag) => {
  try {
    execFileSync(process.execPath, [join(cwd, "scripts/tag-version.mjs"), tag], { stdio: "pipe" })
    return ""
  } catch (e) {
    return String(e.stderr)
  }
}

test("a tag that is v and the version passes, and so does no tag", () => {
  assert.equal(run(root, `v${version}`), "")
  assert.equal(run(root, ""), "")
})

test("any other tag is turned down", () => {
  for (const tag of [version, "v0.0.1", `v${version}-test.1`]) {
    const said = run(root, tag)
    for (const file of files) assert.ok(said.includes(file), `${tag}: ${said}`)
  }
})

test("one file left behind is named", () => {
  for (const behind of files) {
    const copy = mkdtempSync(join(tmpdir(), "tag-version-"))
    for (const file of [...files, "scripts/tag-version.mjs"]) {
      mkdirSync(dirname(join(copy, file)), { recursive: true })
      cpSync(join(root, file), join(copy, file))
    }
    const text = readFileSync(join(copy, behind), "utf8")
    writeFileSync(join(copy, behind), text.replaceAll(version, "0.0.1"))
    const said = run(copy, `v${version}`)
    assert.ok(said.includes(`${behind} has 0.0.1`), said)
    assert.equal(said.trim().split("\n").length, 1, said)
    rmSync(copy, { recursive: true })
  }
})
