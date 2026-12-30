#!/usr/bin/env node
// Writes frontend/public/THIRD-PARTY-LICENSES.txt: every part of other people's
// work that Aurora ships, with its licence text. Exits 1 on a licence outside
// ALLOWED, or a package whose text is neither in it nor named here.
//
//   node scripts/notices.mjs
import { execFileSync } from "node:child_process"
import { existsSync } from "node:fs"
import { readdir, readFile, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { VERSION as PYTHON } from "./android-python.mjs"

/** Licences whose terms can be met inside a GPL-3.0-or-later program. */
const ALLOWED = new Set([
  "0BSD", "blessing", "Apache-2.0", "Apache-2.0 WITH LLVM-exception", "BSD-2-Clause", "BSD-3-Clause", "BSL-1.0",
  "CC0-1.0", "CDLA-Permissive-2.0", "ISC", "MIT", "MIT-0", "MPL-2.0", "OFL-1.1", "PSF-2.0", "Unicode-3.0",
  "Unlicense", "Zlib",
])

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const OUTPUT = path.join(ROOT, "frontend/public/THIRD-PARTY-LICENSES.txt")
const TARGETS = ["x86_64-unknown-linux-gnu", "x86_64-pc-windows-msvc"]
/** The two programs, and the package each is built from */
const PROGRAMS = [["rust/Cargo.toml", "aurora_server"], ["frontend/src-tauri/Cargo.toml", "app"]]

/** Whether an SPDX expression can be met with ALLOWED licences. */
export function allows(expression) {
  const words = String(expression ?? "").replaceAll("/", " OR ").match(/\(|\)|[^\s()]+/g) ?? []
  let at = 0
  const take = (word) => words[at] === word && ++at > 0
  const either = () => {
    let met = all()
    while (take("OR")) met = all() || met
    return met
  }
  const all = () => {
    let met = one()
    while (take("AND")) met = one() && met
    return met
  }
  const one = () => {
    if (take("(")) {
      const met = either()
      return take(")") && met
    }
    let name = words[at++]
    if (take("WITH")) name += ` WITH ${words[at++]}`
    return ALLOWED.has(name)
  }
  return either() && at === words.length
}

const LICENCE_FILE = /^(un)?(licen[sc]e|copying|copyright|notice)([-_.].*)?$/i
const CODE_FILE = /\.(rs|[cm]?[jt]sx?|json)$/i

/** The files of a package that state its terms. */
export async function licenceFiles(dir) {
  const found = []
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      if (/^licen[sc]es$/i.test(entry.name)) found.push(...(await readdir(file)).map((f) => path.join(file, f)))
    } else if (LICENCE_FILE.test(entry.name) && !CODE_FILE.test(entry.name)) found.push(file)
  }
  return found.sort()
}

/** A package with its licence texts; `named` gives the files for those that carry none. */
export async function describe(pkg, named) {
  let files = await licenceFiles(pkg.dir)
  if (!files.length && pkg.licenceFile) files = [path.join(pkg.dir, pkg.licenceFile)]
  if (!files.length) files = named[pkg.name] ?? []
  const texts = await Promise.all(files.map(async (f) => (await readFile(f, "utf8")).replaceAll("\r\n", "\n").trim()))
  return { ...pkg, texts: texts.filter(Boolean) }
}

export function problems(entries) {
  return entries.flatMap((e) => [
    ...(allows(e.licence) ? [] : [`${e.name} ${e.version}: licence "${e.licence}" is not on the allow list`]),
    ...(e.texts.length ? [] : [`${e.name} ${e.version}: no licence text in the package, name one in scripts/notices.mjs`]),
  ])
}

const RULE = "=".repeat(78)
const byName = (a, b) => a.localeCompare(b, "en")

export function render(entries, preamble) {
  const lines = new Set()
  /** text without its spacing -> the text and who uses it */
  const texts = new Map()
  for (const e of entries) {
    const id = `${e.name} ${e.version}`
    lines.add(`${id} — ${e.licence}${e.source ? ` — source: ${e.source}` : ""}`)
    for (const text of e.texts) {
      const key = text.replace(/\s+/g, " ")
      if (!texts.has(key)) texts.set(key, { text, users: new Set() })
      texts.get(key).users.add(id)
    }
  }
  const blocks = [...texts.values()]
    .map(({ text, users }) => `${RULE}\nUsed by: ${[...users].sort(byName).join(", ")}\n${RULE}\n\n${text}\n`)
    .sort(byName)
  return `${preamble}\n\n${RULE}\nPackages\n${RULE}\n\n${[...lines].sort(byName).join("\n")}\n\n${blocks.join("\n")}`
}

/** False for an optional dependency that no feature of `pkg` turns on: cargo metadata names those too. */
function turnedOn(pkg, features, dependency) {
  const declared = (pkg.dependencies ?? []).filter((d) => d.name === dependency && d.kind === null)
  return !declared.length || declared.some((d) => !d.optional ||
    features.some((f) => pkg.features[f]?.some((v) => v === `dep:${d.rename ?? d.name}` || v.startsWith(`${d.rename ?? d.name}/`))))
}

/** The packages of other people that are linked into `root` (from `cargo metadata`). */
export function rustPackages(metadata, root) {
  const packages = new Map(metadata.packages.map((p) => [p.id, p]))
  const nodes = new Map(metadata.resolve.nodes.map((n) => [n.id, n]))
  const seen = new Set()
  const visit = (id) => {
    // a macro runs while compiling: neither it nor what it needs is shipped
    if (seen.has(id) || packages.get(id).targets.some((t) => t.kind.includes("proc-macro"))) return
    seen.add(id)
    const { deps, features = [] } = nodes.get(id)
    for (const dep of deps)
      if (dep.dep_kinds.some((k) => k.kind === null) && turnedOn(packages.get(id), features, packages.get(dep.pkg).name)) visit(dep.pkg)
  }
  visit(metadata.packages.find((p) => p.name === root && !p.source).id)
  return [...seen].map((id) => packages.get(id)).filter((p) => p.source).map((p) => ({
    name: p.name,
    version: p.version,
    licence: p.license ?? undefined,
    licenceFile: p.license_file ?? undefined,
    dir: path.posix.dirname(p.manifest_path.replaceAll("\\", "/")),
    // the MPL asks to say where the source of its files is
    source: p.license?.includes("MPL") ? `https://crates.io/crates/${p.name}/${p.version}` : undefined,
  }))
}

function cargoMetadata(manifest, target) {
  const args = ["metadata", "--format-version", "1", "--locked", "--filter-platform", target, "--manifest-path", manifest]
  const out = execFileSync(process.env.CARGO || "cargo", args, { cwd: ROOT, maxBuffer: 1 << 26 })
  return JSON.parse(out)
}

/** "name@dir" of the npm package a bundled module comes from. */
function packageOf(id) {
  const file = id.replace(/^\0/, "").split("?")[0]
  const at = file.lastIndexOf("/node_modules/")
  if (at < 0) return
  const [first, second] = file.slice(at + 14).split("/")
  const name = first.startsWith("@") ? `${first}/${second}` : first
  return [name, file.slice(0, at + 14) + name]
}

/** The npm packages whose code, styles or fonts end up in the window: found by building it. */
async function windowPackages() {
  const frontend = path.join(ROOT, "frontend")
  const vite = createRequire(path.join(frontend, "package.json")).resolve("vite/package.json")
  const { build } = await import(pathToFileURL(path.join(path.dirname(vite), "dist/node/index.js")))
  const found = new Map()
  const add = (entry) => entry && found.set(...entry)
  const listPackages = () => ({
    name: "list-packages",
    generateBundle(_, bundle) {
      for (const file of Object.values(bundle))
        for (const [id, module] of Object.entries(file.modules ?? {}))
          if (module.renderedLength) add(packageOf(id))
    },
  })
  await build({
    root: frontend,
    configFile: path.join(frontend, "vite.config.ts"),
    logLevel: "error",
    build: { write: false },
    plugins: [listPackages()],
    // a worker is a bundle of its own
    worker: { plugins: () => [listPackages()] },
  })
  // what stylesheets @import leaves no module behind
  const styles = (await readdir(path.join(frontend, "src"), { recursive: true })).filter((f) => f.endsWith(".css"))
  for (const file of styles) {
    const css = await readFile(path.join(frontend, "src", file), "utf8")
    for (const [, from] of css.matchAll(/@import\s+(?:url\()?['"]([^'".][^'"]*)['"]/g)) {
      const entry = packageOf(`${frontend}/node_modules/${from}`)
      if (entry && existsSync(entry[1])) add(entry)
    }
  }
  return Promise.all([...found].map(async ([name, dir]) => {
    const manifest = JSON.parse(await readFile(path.join(dir, "package.json"), "utf8"))
    return { name, version: manifest.version, licence: manifest.license, dir }
  }))
}

const text = (file) => path.join(ROOT, "scripts/licences", file)

/** Texts for packages that carry none, taken from each project's own repository. */
const NAMED = [
  [/^(symphonia(-.+)?|selectors)$/, "MPL-2.0.txt"],
  [/^(lofty|ogg_pager)$/, "lofty.txt"],
  [/^lindera(-.+)?$/, "lindera.txt"],
  [/^dasp_sample$/, "dasp.txt"],
  [/^alloc-stdlib$/, "alloc-stdlib.txt"],
  [/^dlopen2$/, "dlopen2.txt"],
  [/^libappindicator-sys$/, "libappindicator.txt"],
  [/^webview2-com(-sys)?$/, "webview2-rs.txt"],
  [/^onnxruntime-web$/, "onnxruntime.txt"],
]

const namedFor = (packages) =>
  Object.fromEntries(packages.flatMap(({ name }) =>
    NAMED.filter(([pattern]) => pattern.test(name)).map(([, file]) => [name, [text(file)]])))

/** Parts that are not packages of their own. */
async function others(rust) {
  const inside = (name) => rust.find((p) => p.name === name)
  const header = await readFile(path.join(inside("libsqlite3-sys").dir, "sqlite3/sqlite3.h"), "utf8")
  const compiler = execFileSync("rustc", ["--version"], { cwd: ROOT }).toString().split(" ")[1]
  const parts = [
    ["SQLite", header.match(/#define SQLITE_VERSION\s+"([^"]+)"/)[1], "blessing", "sqlite.txt"],
    ["Rust standard library", compiler, "MIT OR Apache-2.0", "Apache-2.0.txt"],
    ["Microsoft WebView2 loader (Windows)", `with webview2-com-sys ${inside("webview2-com-sys").version}`,
      "BSD-3-Clause", "webview2-loader.txt"],
    ["shadcn/ui", "(component styles copied into Aurora)", "MIT", "shadcn.txt"],
    ["Bergamot translator and models by Mozilla", "0.6.0 (source: https://github.com/mozilla/translations)", "MPL-2.0", "MPL-2.0.txt"],
    ["ONNX Runtime by Microsoft (a file downloaded for Telugu, Hindi and Tamil)", "1.31.1", "MIT", "onnxruntime.txt"],
    ["IndicTrans2 by AI4Bharat", "200M distilled, changed for Aurora: quantized and split (source: https://github.com/AI4Bharat/IndicTrans2)",
      "MIT", "indictrans2.txt"],
    ["Python, with OpenSSL, expat and libffi (Android)", PYTHON, "PSF-2.0 AND Apache-2.0 AND MIT", "python.txt"],
  ]
  return Promise.all(parts.map(async ([name, version, licence, file]) =>
    ({ name, version, licence, texts: [(await readFile(text(file), "utf8")).trim()] })))
}

const PREAMBLE = `Aurora © 2026 Prajith Malepati. Free software under the GNU General Public
License, version 3 or later; its text is in the file LICENSE. No warranty.
Source: https://github.com/prajithmalepati/Aurora

Aurora is built with the work of others, listed below with the licences under
which they share it. Sources of the Rust crates: https://crates.io, of the npm
packages: https://www.npmjs.com.

The AppImage also carries system libraries from Ubuntu 22.04, each under its own
licence. Their licences and sources are Ubuntu's: https://packages.ubuntu.com/jammy
and https://launchpad.net/ubuntu/+source.`

async function main() {
  const rust = PROGRAMS.flatMap(([manifest, root]) =>
    TARGETS.flatMap((target) => rustPackages(cargoMetadata(manifest, target), root)))
  const unique = new Map(rust.map((p) => [`${p.name} ${p.version}`, p]))
  const packages = [...unique.values(), ...(await windowPackages())]
  const named = namedFor(packages)
  const described = await Promise.all(packages.map((p) => describe(p, named)))
  const entries = [...described, ...(await others([...unique.values()]))]
  const found = problems(entries)
  if (found.length) {
    console.error(found.join("\n"))
    process.exit(1)
  }
  await writeFile(OUTPUT, render(entries, PREAMBLE))
  console.log(`${entries.length} parts listed in ${path.relative(ROOT, OUTPUT)}`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main()
