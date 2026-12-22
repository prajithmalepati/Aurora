// node --test scripts/tests/release-age.test.mjs   (made-up data, no network)
import assert from "node:assert/strict"
import { test } from "node:test"
import { cratePackages, indexPath, key, npmPackages, tooYoung } from "../release-age.mjs"

test("npm lock: nested and aliased packages are named, foreign sources are not datable", () => {
  const lock = JSON.stringify({ packages: {
    "": { name: "app", version: "1.0.0" },
    "node_modules/a": { version: "1.0.0", resolved: "https://registry.npmjs.org/a/-/a-1.0.0.tgz" },
    "node_modules/a/node_modules/@s/b": { version: "2.0.0" },
    "node_modules/alias": { name: "real", version: "3.0.0" },
    "node_modules/git": { version: "1.0.0", resolved: "git+ssh://example.invalid/x.git" },
  } })
  assert.deepEqual(npmPackages(lock).map((p) => [key(p), p.dated]), [
    ["npm:a@1.0.0", true], ["npm:@s/b@2.0.0", true], ["npm:real@3.0.0", true], ["npm:git@1.0.0", false],
  ])
})

test("Cargo.lock: workspace members are skipped", () => {
  const lock = `version = 4

[[package]]
name = "mine"
version = "0.1.0"

[[package]]
name = "serde"
version = "1.0.0"
source = "registry+https://github.com/rust-lang/crates.io-index"
`
  assert.deepEqual(cratePackages(lock).map(key), ["crate:serde@1.0.0"])
})

test("the index path follows the length of the name", () => {
  assert.deepEqual(["a", "ab", "abc", "Serde"].map(indexPath), ["1/a", "2/ab", "3/a/abc", "se/rd/serde"])
})

test("young and undated packages are reported unless excepted", () => {
  const p = (name) => ({ kind: "npm", name, version: "1.0.0" })
  const published = new Map([
    ["npm:old@1.0.0", "2026-01-01T00:00:00Z"],
    ["npm:young@1.0.0", "2026-01-09T00:00:00Z"],
    ["npm:fix@1.0.0", "2026-01-09T00:00:00Z"],
  ])
  const found = tooYoung(["old", "young", "fix", "undated"].map(p), published, Date.parse("2026-01-03"), {
    "npm:fix@1.0.0": "security fix",
  })
  assert.deepEqual(found.map((f) => f.name), ["young", "undated"])
})
