// node --test scripts/tests/release-age.test.mjs   (made-up data, no network)
import assert from "node:assert/strict"
import { test } from "node:test"
import { cratePackages, indexPath, key, npmPackages, securityFix, tooYoung } from "../release-age.mjs"

const tgz = (name, version) => `https://registry.npmjs.org/${name}/-/${name.split("/").pop()}-${version}.tgz`
const npmLock = (packages) => npmPackages(JSON.stringify({ packages: { "": { name: "app" }, ...packages } }))

test("npm lock: nested and aliased packages are named from a matching address", () => {
  const found = npmLock({
    "node_modules/a": { version: "1.0.0", resolved: tgz("a", "1.0.0") },
    "node_modules/a/node_modules/@s/b": { version: "2.0.0", resolved: tgz("@s/b", "2.0.0") },
    "node_modules/alias": { name: "real", version: "3.0.0", resolved: tgz("real", "3.0.0") },
  })
  assert.deepEqual(found.map(key), ["npm:a@1.0.0", "npm:@s/b@2.0.0", "npm:real@3.0.0"])
})

test("npm lock: an address for another package or version is not trusted", () => {
  const found = npmLock({
    "node_modules/old": { version: "1.0.0", resolved: tgz("evil", "1.0.0") },
    "node_modules/pinned": { version: "1.0.0", resolved: tgz("pinned", "9.0.0") },
  })
  assert.deepEqual(found.map((p) => p.origin), [tgz("evil", "1.0.0"), tgz("pinned", "9.0.0")])
})

test("npm lock: no address means no date", () => {
  const found = npmLock({ "node_modules/bare": { version: "1.0.0" } })
  assert.deepEqual(found.map(key), ["npm:bare@1.0.0 without a download address"])
})

test("npm lock: a young package falsely marked as bundled is still dated and reported", () => {
  const found = npmLock({ "node_modules/sneaky": { version: "1.0.0", inBundle: true } })
  const published = new Map([["npm:sneaky@1.0.0", "2026-01-09T00:00:00Z"]])
  assert.deepEqual(tooYoung(found, published, Date.parse("2026-01-03"), {}).map(key), ["npm:sneaky@1.0.0"])
})

test("npm lock: only plain names and exact versions are dated, bundled or not", () => {
  const bad = (name, version, extra) => ({ [`node_modules/${name}`]: { version, resolved: tgz(name, version), ...extra } })
  const found = npmLock({
    ...bad("../left-pad", "1.0.0"),
    ...bad("@s/b/c", "1.0.0"),
    ...bad("ranged", "^1.0.0"),
    ...bad("addressed", "https://example.invalid/x.tgz"),
    "node_modules/x": { name: "a/../b", version: "1.0.0", inBundle: true },
  })
  assert.equal(found.length, 5)
  for (const p of found) assert.equal(p.origin, "with an invalid name or version", p.name)
})

test("Cargo.lock: workspace members are skipped, a git copy does not hide behind the registry one", () => {
  const entry = (source) => `[[package]]\nname = "serde"\nversion = "1.0.0"\n${source}`
  const lock = [
    `version = 4\n\n[[package]]\nname = "mine"\nversion = "0.1.0"\n`,
    entry(`source = "registry+https://github.com/rust-lang/crates.io-index"\n`),
    entry(`source = "git+https://example.invalid/serde#abc"\n`),
  ].join("\n")
  assert.deepEqual(cratePackages(lock).map(key), [
    "crate:serde@1.0.0",
    "crate:serde@1.0.0 git+https://example.invalid/serde#abc",
  ])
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
  const found = tooYoung([...["old", "young", "fix", "undated"].map(p), { ...p("old"), origin: "git+x" }], published, Date.parse("2026-01-03"), {
    "npm:fix@1.0.0": "security fix",
  })
  assert.deepEqual(found.map(key), ["npm:young@1.0.0", "npm:undated@1.0.0", "npm:old@1.0.0 git+x"])
})

const young = (version) => ({ kind: "crate", name: "a", version, at: "2026-01-09T00:00:00Z" })
/** An advisory against one package that names the version fixing it. */
const advisory = (fixed, { name = "a", ecosystem = "crates.io", ...rest } = {}) => ({
  id: "RUSTSEC-1",
  affected: [{ package: { name, ecosystem }, ranges: [{ events: [{ introduced: "0" }, { fixed }] }] }],
  ...rest,
})
/** An osv.dev with these advisories for the package and these for each version. */
const osv = (known, byVersion = {}) => async ({ version }) => ({ vulns: version ? (byVersion[version] ?? []) : known })

test("exactly the fixed version passes, one release later does not", async () => {
  const ask = osv([advisory("1.2.0")])
  assert.equal(await securityFix(young("1.2.0"), ask), "RUSTSEC-1")
  assert.equal(await securityFix(young("1.2.1"), ask), undefined)
})

test("advisories on a later page are read", async () => {
  const ask = async ({ version, page_token }) =>
    version ? {} : page_token ? { vulns: [advisory("1.2.0")] } : { next_page_token: "2" }
  assert.equal(await securityFix(young("1.2.0"), ask), "RUSTSEC-1")
})

test("a fixed version with a hole of its own fails", async () => {
  const ask = osv([advisory("1.2.0")], { "1.2.0": [advisory("1.3.0")] })
  assert.equal(await securityFix(young("1.2.0"), ask), undefined)
})

test("another package or ecosystem, a withdrawn advisory or a note is no reason", async () => {
  const note = advisory("1.2.0")
  note.affected[0].database_specific = { informational: "unsound" }
  for (const found of [
    advisory("1.2.0", { name: "b" }),
    advisory("1.2.0", { ecosystem: "npm" }),
    advisory("1.2.0", { withdrawn: "2025-12-30T00:00:00Z" }),
    note,
  ]) assert.equal(await securityFix(young("1.2.0"), osv([found])), undefined)
})

test("it fails when osv.dev cannot be reached", async (t) => {
  t.mock.method(console, "error", () => {})
  const down = async () => { throw new Error("fetch failed") }
  assert.equal(await securityFix(young("1.2.0"), down), undefined)
})
