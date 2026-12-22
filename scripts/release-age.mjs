#!/usr/bin/env node
// Lists every locked package published less than 7 days ago, in all three lock
// files, and exits 1 if there is one. A hacked release is usually caught within
// days, so only a security fix may be younger: name it in EXCEPTIONS.
//
//   node scripts/release-age.mjs [--before 2026-01-31T00:00:00Z]
import { readFile } from "node:fs/promises"
import { fileURLToPath, pathToFileURL } from "node:url"

export const DAYS = 7
/**
 * "npm:name@version" or "crate:name@version" -> why it may be younger. One from
 * outside the registry is named with its origin, as this script prints it.
 */
export const EXCEPTIONS = {}

const NPM_LOCKS = ["frontend/package-lock.json"]
const CARGO_LOCKS = ["rust/Cargo.lock", "frontend/src-tauri/Cargo.lock"]
const CRATES_IO = "registry+https://github.com/rust-lang/crates.io-index"
const NPM_REGISTRY = "https://registry.npmjs.org/"
const HEADERS = { "User-Agent": "release-age-check" }

/** The registry's address for one version: what npm downloads for it. */
const tarball = (name, version) => `${NPM_REGISTRY}${name}/-/${name.split("/").pop()}-${version}.tgz`

/** Shipped inside the tarball of an ancestor, so it has no address of its own. */
function isBundled(packages, path) {
  if (!packages[path].inBundle || packages[path].resolved) return false
  const parts = path.split("node_modules/")
  const name = parts.at(-1)
  return parts.slice(1, -1).some((_, i) => {
    const ancestor = parts.slice(0, i + 2).join("node_modules/").replace(/\/$/, "")
    return packages[ancestor]?.bundleDependencies?.includes(name)
  })
}

/**
 * Packages of a package-lock.json. One whose download address is not the
 * registry's for the name and version it states has an `origin` and no date.
 */
export function npmPackages(text) {
  const { packages } = JSON.parse(text)
  return Object.entries(packages).flatMap(([path, entry]) => {
    if (!path || entry.link || isBundled(packages, path)) return []
    const name = entry.name ?? path.split("node_modules/").pop()
    const found = { kind: "npm", name, version: entry.version }
    if (entry.resolved === tarball(name, entry.version)) return [found]
    return [{ ...found, origin: entry.resolved ?? "without a download address" }]
  })
}

/** Packages of a Cargo.lock that come from outside the workspace. */
export function cratePackages(text) {
  return text.split("[[package]]").slice(1).flatMap((block) => {
    const field = (key) => block.match(new RegExp(`^${key} = "([^"]+)"`, "m"))?.[1]
    const source = field("source")
    if (!source) return []
    const found = { kind: "crate", name: field("name"), version: field("version") }
    return [source === CRATES_IO ? found : { ...found, origin: source }]
  })
}

/** Names a package and, when it is not the registry's, where it comes from. */
export const key = (p) => `${p.kind}:${p.name}@${p.version}${p.origin ? ` ${p.origin}` : ""}`

/** Where the sparse index keeps a crate. */
export function indexPath(name) {
  const n = name.toLowerCase()
  if (n.length <= 2) return `${n.length}/${n}`
  if (n.length === 3) return `3/${n[0]}/${n}`
  return `${n.slice(0, 2)}/${n.slice(2, 4)}/${n}`
}

/** Packages newer than `cutoff`, or with no known publish time, minus the exceptions. */
export function tooYoung(packages, published, cutoff, exceptions = EXCEPTIONS) {
  return packages
    .map((p) => ({ ...p, at: published.get(key(p)) }))
    .filter((p) => !(key(p) in exceptions) && !(Date.parse(p.at) < cutoff))
}

async function get(url) {
  const res = await fetch(url, { headers: HEADERS })
  if (!res.ok) throw new Error(`${res.status} from ${url}`)
  return res
}

async function npmTimes(name) {
  const doc = await (await get(NPM_REGISTRY + name.replace("/", "%2F"))).json()
  return Object.entries(doc.time)
}

async function crateTimes(name) {
  const lines = (await (await get(`https://index.crates.io/${indexPath(name)}`)).text()).trim().split("\n")
  return lines.map((line) => JSON.parse(line)).map((v) => [v.vers, v.pubtime])
}

/** Publish time of each package, asking once per name, `width` requests at once. */
async function publishTimes(packages, lookup, width) {
  const times = new Map()
  const names = [...new Set(packages.filter((p) => !p.origin).map((p) => p.name))]
  const worker = async () => {
    for (let name = names.pop(); name !== undefined; name = names.pop()) {
      const byVersion = new Map(await lookup(name))
      for (const p of packages.filter((q) => !q.origin && q.name === name)) times.set(key(p), byVersion.get(p.version))
    }
  }
  await Promise.all(Array.from({ length: width }, worker))
  return times
}

async function locked(root, files, parse) {
  const all = await Promise.all(files.map(async (f) => parse(await readFile(new URL(f, root), "utf8"))))
  return [...new Map(all.flat().map((p) => [key(p), p])).values()]
}

async function main(args) {
  const before = args.indexOf("--before")
  const cutoff = before < 0 ? Date.now() - DAYS * 86_400_000 : Date.parse(args[before + 1])
  if (Number.isNaN(cutoff)) throw new Error("--before needs a date")
  const root = pathToFileURL(fileURLToPath(new URL("..", import.meta.url)))
  const npm = await locked(root, NPM_LOCKS, npmPackages)
  const crates = await locked(root, CARGO_LOCKS, cratePackages)
  const [npmAt, cratesAt] = await Promise.all([
    publishTimes(npm, npmTimes, 8),
    // crates.io asks to be gone over gently: one request at a time.
    publishTimes(crates, crateTimes, 1),
  ])
  const published = new Map([...npmAt, ...cratesAt])
  const young = tooYoung([...npm, ...crates], published, cutoff)
  for (const p of young) console.log(`${key(p)}  ${p.at ?? "publish time unknown"}`)
  console.log(`${npm.length} npm and ${crates.length} crate versions checked, ${young.length} published after ${new Date(cutoff).toISOString()}`)
  return young.length ? 1 : 0
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exitCode = await main(process.argv.slice(2))
