#!/usr/bin/env node
// Lists every locked package published less than 7 days ago, in all three lock
// files, and exits 1 if there is one. A hacked release is usually caught within
// days, so only a security fix may be younger. That is found out at osv.dev;
// anything else is named in EXCEPTIONS.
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

const NAME = /^(?:@[a-z0-9~-][a-z0-9._~-]*\/)?[a-z0-9~-][a-z0-9._~-]*$/i
const VERSION = /^\d+\.\d+\.\d+(?:-[0-9a-z.-]+)?(?:\+[0-9a-z.-]+)?$/i

/** The registry's address for one version: what npm downloads for it. */
const tarball = (name, version) => `${NPM_REGISTRY}${name}/-/${name.split("/").pop()}-${version}.tgz`

/**
 * Packages of a package-lock.json. One whose download address is not the
 * registry's for the name and version it states has an `origin` and no date.
 * A bundled one has no address: it is dated by what it states, like the rest.
 */
export function npmPackages(text) {
  const { packages } = JSON.parse(text)
  return Object.entries(packages).flatMap(([path, entry]) => {
    if (!path || entry.link) return []
    const name = entry.name ?? path.split("node_modules/").pop()
    const found = { kind: "npm", name, version: entry.version }
    // Checked first: the name goes into addresses that are asked for below.
    if (!NAME.test(name) || !VERSION.test(entry.version)) return [{ ...found, origin: "with an invalid name or version" }]
    const bundled = entry.inBundle && !entry.resolved
    if (bundled || entry.resolved === tarball(name, entry.version)) return [found]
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

const STABLE = /^(\d+)\.(\d+)\.(\d+)(?:\+[0-9a-z.-]+)?$/i
const parts = (version) => version.match(STABLE)?.slice(1).map(Number)
const compare = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]

/** Whether two versions are compatible by semver: 1.x, 0.2.x or only 0.0.3. */
function sameLine(a, b) {
  const fixed = a[0] > 0 ? 1 : a[1] > 0 ? 2 : 3
  return a.slice(0, fixed).every((n, i) => n === b[i])
}

/** The newest stable version, not withdrawn, that the young one could have stayed on. */
export function olderVersion(version, releases, cutoff) {
  const young = parts(version.split("-")[0])
  return releases
    .filter(([v, at, withdrawn]) => !withdrawn && parts(v) && Date.parse(at) < cutoff)
    .filter(([v]) => sameLine(young, parts(v)) && compare(parts(v), young) < 0)
    .map(([v]) => v)
    .sort((a, b) => compare(parts(a), parts(b)))
    .at(-1)
}

/** Ids of the known holes: not withdrawn advisories, nor notes that a crate has no maintainer. */
async function holes(p, version, ask) {
  const body = { package: { name: p.name, ecosystem: p.kind === "npm" ? "npm" : "crates.io" }, version }
  const answer = await ask(body)
  if (answer.next_page_token) throw new Error("osv.dev answered only in part")
  const note = (v) => ["unmaintained", "notice"].includes(v.database_specific?.informational)
  return (answer.vulns ?? [])
    .filter((v) => !v.withdrawn && !v.affected?.every(note))
    .map((v) => v.id)
}

/**
 * The advisory a young version fixes: the older one it replaces has a known
 * hole and it has none. Undefined when that cannot be shown.
 */
export async function securityFix(p, releases, cutoff, ask) {
  const older = !p.origin && p.at && olderVersion(p.version, releases, cutoff)
  if (!older) return undefined
  try {
    const [before, after] = await Promise.all([holes(p, older, ask), holes(p, p.version, ask)])
    return after.length ? undefined : before[0]
  } catch (error) {
    console.error(`${key(p)}: ${error.message}`)
    return undefined
  }
}

async function askOsv(body) {
  const res = await fetch("https://api.osv.dev/v1/query", { method: "POST", headers: HEADERS, body: JSON.stringify(body) })
  if (!res.ok) throw new Error(`${res.status} from osv.dev`)
  return res.json()
}

async function get(url) {
  const res = await fetch(url, { headers: HEADERS })
  if (!res.ok) throw new Error(`${res.status} from ${url}`)
  return res
}

async function npmTimes(name) {
  const doc = await (await get(NPM_REGISTRY + encodeURIComponent(name))).json()
  return Object.entries(doc.time).map(([v, at]) => [v, at, !doc.versions[v] || Boolean(doc.versions[v].deprecated)])
}

async function crateTimes(name) {
  const lines = (await (await get(`https://index.crates.io/${indexPath(name)}`)).text()).trim().split("\n")
  return lines.map((line) => JSON.parse(line)).map((v) => [v.vers, v.pubtime, v.yanked])
}

/**
 * Publish time of each package, asking once per name, `width` requests at once.
 * The answers are kept in `releases`, by `kind:name`.
 */
async function publishTimes(packages, lookup, width, releases) {
  const times = new Map()
  const names = [...new Set(packages.filter((p) => !p.origin).map((p) => p.name))]
  const worker = async () => {
    for (let name = names.pop(); name !== undefined; name = names.pop()) {
      const found = await lookup(name)
      const byVersion = new Map(found)
      for (const p of packages.filter((q) => !q.origin && q.name === name)) {
        times.set(key(p), byVersion.get(p.version))
        releases.set(`${p.kind}:${name}`, found)
      }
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
  const releases = new Map()
  const [npmAt, cratesAt] = await Promise.all([
    publishTimes(npm, npmTimes, 8, releases),
    // crates.io asks to be gone over gently: one request at a time.
    publishTimes(crates, crateTimes, 1, releases),
  ])
  const published = new Map([...npmAt, ...cratesAt])
  let young = 0
  for (const p of tooYoung([...npm, ...crates], published, cutoff)) {
    const fixes = await securityFix(p, releases.get(`${p.kind}:${p.name}`), cutoff, askOsv)
    if (fixes) console.log(`${key(p)}  security fix, ${fixes}`)
    else {
      console.log(`${key(p)}  ${p.at ?? "publish time unknown"}`)
      young += 1
    }
  }
  console.log(`${npm.length} npm and ${crates.length} crate versions checked, ${young} published after ${new Date(cutoff).toISOString()} without reason`)
  return young ? 1 : 0
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exitCode = await main(process.argv.slice(2))
