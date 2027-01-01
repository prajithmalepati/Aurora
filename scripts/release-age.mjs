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
export const EXCEPTIONS = {
  "crate:zbus@5.19.3": "the fix of RUSTSEC-2026-0752",
  "crate:zbus_macros@5.19.3": "zbus 5.19.3 needs it, the fix of RUSTSEC-2026-0752",
  "crate:zvariant@5.15.2": "zbus 5.19.2 needs it, the fix of RUSTSEC-2026-0740",
  "crate:zvariant_utils@4.2.1": "zbus 5.19.2 needs it, the fix of RUSTSEC-2026-0740",
}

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

const ECOSYSTEM = { npm: "npm", crate: "crates.io" }
const UNMAINTAINED = ["unmaintained", "notice"]

/** Every advisory osv.dev has for a query, all pages of it. */
async function advisories(query, ask) {
  const found = []
  let token
  do {
    const answer = await ask(token ? { ...query, page_token: token } : query)
    found.push(...(answer.vulns ?? []))
    token = answer.next_page_token
  } while (token)
  return found.filter((v) => !v.withdrawn)
}

const about = (advisory, p) =>
  (advisory.affected ?? []).filter((a) => a.package?.name === p.name && a.package.ecosystem === ECOSYSTEM[p.kind])

/** Whether an advisory about a hole, not a mere note, says this very version fixes it. */
const namesAsFix = (advisory, p) =>
  about(advisory, p).some(
    (a) =>
      ![...UNMAINTAINED, "unsound"].includes(a.database_specific?.informational) &&
      a.ranges?.some((range) => range.events.some((event) => event.fixed === p.version)),
  )

const isHole = (advisory, p) => !about(advisory, p).every((a) => UNMAINTAINED.includes(a.database_specific?.informational))

/**
 * The advisory a young version is the named fix of, if it has no hole of its
 * own. Undefined when that cannot be shown. A later release is not a fix.
 */
export async function securityFix(p, ask) {
  if (p.origin || !p.at) return undefined
  const query = { package: { name: p.name, ecosystem: ECOSYSTEM[p.kind] } }
  try {
    const fixed = (await advisories(query, ask)).find((v) => namesAsFix(v, p))
    if (!fixed) return undefined
    const own = await advisories({ ...query, version: p.version }, ask)
    return own.some((v) => isHole(v, p)) ? undefined : fixed.id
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
  let young = 0
  for (const p of tooYoung([...npm, ...crates], published, cutoff)) {
    const fixes = await securityFix(p, askOsv)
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
