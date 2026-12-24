import assert from "node:assert/strict"
import { mkdtemp, mkdir, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import test from "node:test"

import { allows, describe, licenceFiles, problems, render, rustPackages } from "../notices.mjs"

test("a choice needs one allowed licence, a combination needs all of them", () => {
  assert.ok(allows("MIT"))
  assert.ok(allows("MIT OR GPL-2.0-only"))
  assert.ok(allows("Unlicense/MIT"))
  assert.ok(allows("Apache-2.0 WITH LLVM-exception"))
  assert.ok(allows("(MIT OR Apache-2.0) AND Unicode-3.0"))
  assert.ok(!allows("GPL-2.0-only"))
  assert.ok(!allows("MIT AND SSPL-1.0"))
  assert.ok(!allows("(MIT OR Apache-2.0) AND CC-BY-NC-4.0"))
  assert.ok(!allows("Apache-2.0 WITH Commons-Clause"))
  assert.ok(!allows(""))
  assert.ok(!allows(undefined))
  assert.ok(!allows("(MIT"))
})

/** A package folder holding `files`. */
async function folder(files) {
  const dir = await mkdtemp(path.join(tmpdir(), "notices-"))
  for (const [name, text] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(dir, name)), { recursive: true })
    await writeFile(path.join(dir, name), text)
  }
  return dir
}

test("licence texts are the licence, notice and copying files of a package", async () => {
  const dir = await folder({
    "LICENSE-MIT": "m", "license.md": "l", COPYING: "c", NOTICE: "n", "UNLICENSE": "u",
    "LICENSES/Zlib.txt": "z", "README.md": "r", "licensing.rs": "code",
  })
  const found = (await licenceFiles(dir)).map((f) => path.relative(dir, f).replaceAll(path.sep, "/"))
  assert.deepEqual(found.sort(), ["COPYING", "LICENSE-MIT", "LICENSES/Zlib.txt", "NOTICE", "UNLICENSE", "license.md"])
})

test("a package is described with its texts, or with the ones named for it", async () => {
  const dir = await folder({ LICENSE: "Own text\r\n" })
  const own = await describe({ name: "a", version: "1.0.0", licence: "MIT", dir }, {})
  assert.deepEqual(own.texts, ["Own text"])
  const bare = { name: "b", version: "2.0.0", licence: "MIT", dir: await folder({}) }
  assert.deepEqual((await describe(bare, {})).texts, [])
  assert.deepEqual((await describe(bare, { b: [path.join(dir, "LICENSE")] })).texts, ["Own text"])
})

test("a package with no allowed licence or no text is a problem", () => {
  const ok = { name: "a", version: "1", licence: "MIT", texts: ["t"] }
  assert.deepEqual(problems([ok]), [])
  const found = problems([ok, { ...ok, name: "bad", licence: "GPL-2.0-only" }, { ...ok, name: "bare", texts: [] }])
  assert.equal(found.length, 2)
  assert.match(found[0], /bad 1.*GPL-2\.0-only/)
  assert.match(found[1], /bare 1.*no licence text/)
})

test("the list names every package once and prints equal texts once", () => {
  const entry = (name, text, extra = {}) => ({ name, version: "1.0", licence: "MIT", texts: [text], ...extra })
  const out = render([entry("zed", "Same  text"), entry("abc", "Same text"), entry("zed", "Same  text"),
    entry("mpl", "Other", { licence: "MPL-2.0", source: "https://example.org/mpl" })], "About this file")
  assert.ok(out.startsWith("About this file"))
  assert.equal(out.match(/Same +text/g).length, 1)
  assert.equal(out.match(/^zed 1\.0 /gm).length, 1)
  assert.match(out, /^mpl 1\.0 — MPL-2\.0 — source: https:\/\/example\.org\/mpl$/m)
  assert.match(out, /Used by: abc 1\.0, zed 1\.0/)
})

test("Rust packages are those linked in: no build, test or macro-only ones", () => {
  const pkg = (name, extra = {}) => ({
    id: name, name, version: "1.0.0", license: "MIT", license_file: null, source: "registry",
    repository: null, manifest_path: `/r/${name}/Cargo.toml`, targets: [{ kind: ["lib"] }], ...extra,
  })
  const dep = (name, kind = null) => ({ pkg: name, dep_kinds: [{ kind }] })
  const metadata = {
    packages: [
      pkg("root", { source: null }), pkg("ours", { source: null }), pkg("used"), pkg("deeper"), pkg("builder"),
      pkg("tester"), pkg("macro", { targets: [{ kind: ["proc-macro"] }] }), pkg("of-macro"),
      pkg("mpl", { license: "MPL-2.0" }),
    ],
    resolve: {
      nodes: [
        { id: "root", deps: [dep("ours"), dep("builder", "build"), dep("tester", "dev"), dep("macro")] },
        { id: "ours", deps: [dep("used"), dep("mpl")] },
        { id: "used", deps: [dep("deeper")] },
        { id: "macro", deps: [dep("of-macro")] },
        ...["deeper", "builder", "tester", "of-macro", "mpl"].map((id) => ({ id, deps: [] })),
      ],
    },
  }
  const found = rustPackages(metadata, "root")
  assert.deepEqual(found.map((p) => p.name).sort(), ["deeper", "mpl", "used"])
  assert.equal(found.find((p) => p.name === "mpl").source, "https://crates.io/crates/mpl/1.0.0")
  assert.equal(found.find((p) => p.name === "used").source, undefined)
  assert.equal(found.find((p) => p.name === "used").dir, "/r/used")
})

test("Rust packages: an optional one that no feature turns on is not linked in", () => {
  const pkg = (name, extra = {}) => ({
    id: name, name, version: "1.0.0", license: "MIT", license_file: null, source: "registry",
    manifest_path: `/r/${name}/Cargo.toml`, targets: [{ kind: ["lib"] }], dependencies: [], features: {}, ...extra,
  })
  // cargo metadata names both: "weak?/x" mentions a package without turning it on
  const optional = (name, rename = null) => ({ name, rename, kind: null, optional: true })
  const user = pkg("user", {
    dependencies: [optional("weak"), optional("turned-on", "alias")],
    features: { extra: ["weak?/x"], on: ["dep:alias"] },
  })
  const metadata = {
    packages: [pkg("root", { source: null }), user, pkg("weak"), pkg("turned-on")],
    resolve: {
      nodes: [
        { id: "root", deps: [{ pkg: "user", dep_kinds: [{ kind: null }] }] },
        { id: "user", features: ["extra", "on"], deps: ["weak", "turned-on"].map((p) => ({ pkg: p, dep_kinds: [{ kind: null }] })) },
        { id: "weak", deps: [] },
        { id: "turned-on", deps: [] },
      ],
    },
  }
  assert.deepEqual(rustPackages(metadata, "root").map((p) => p.name).sort(), ["turned-on", "user"])
})
