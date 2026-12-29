import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import path from "node:path"
import test from "node:test"

/** The lines of a table of a Cargo.toml, up to the next one. */
function table(file, name) {
  const text = readFileSync(path.join(import.meta.dirname, "../..", file), "utf8").replaceAll("\r\n", "\n")
  const [, rest] = text.split(`\n[${name}]\n`)
  assert.ok(rest, `${file} has no [${name}]`)
  return rest.split("\n[")[0].split("\n").filter((line) => line && !line.startsWith("#"))
}

test("the desktop app is held to the same lints as the server and the engine", () => {
  for (const kind of ["rust", "clippy"]) {
    assert.deepEqual(table("frontend/src-tauri/Cargo.toml", `lints.${kind}`), table("rust/Cargo.toml", `workspace.lints.${kind}`))
  }
})

test("every crate takes the workspace's lints", () => {
  for (const crate of ["core", "server", "audio"]) assert.deepEqual(table(`rust/${crate}/Cargo.toml`, "lints"), ["workspace = true"])
})
