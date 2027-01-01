// What both measurements of a very large library share: starting a server on the generated library, and the numbers.
import { spawn } from "node:child_process"
import { appendFileSync, copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { parseArgs } from "node:util"

export const PORT = 8011
export const API = `http://127.0.0.1:${PORT}`
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** `--old <server> --new <server> --data <dir> --out <dir>` and whatever else a script asks for. */
export function args(extra = {}) {
  const options = { old: {}, new: {}, data: {}, out: {}, reps: {}, ...extra }
  for (const key of Object.keys(options)) options[key] = { type: "string" }
  return parseArgs({ options }).values
}

/** The library each side opens. The old program made `aurora.db`; the new one gets a copy of its own, because an upgraded
 *  library cannot be opened by the old one any more. */
export function libraries(data) {
  const [old, own] = ["aurora.db", "aurora-new.db"]
  if (!existsSync(join(data, own))) copyFileSync(join(data, old), join(data, own))
  return { old, new: own }
}

/** Which version of the library's tables this is. */
export function tables(data, library) {
  const db = new DatabaseSync(join(data, library), { readOnly: true })
  const { user_version: version } = db.prepare("PRAGMA user_version").get()
  db.close()
  return version
}

export async function startServer(bin, data, library = "aurora.db") {
  const started = performance.now()
  const child = spawn(bin, [], {
    stdio: ["ignore", "ignore", "inherit"],
    env: {
      ...process.env,
      AURORA_DATA_DIR: data,
      AURORA_DB_PATH: join(data, library),
      AURORA_PLAYLIST_IMAGES_DIR: join(data, "playlist-images"),
      AURORA_PORT: String(PORT),
    },
  })
  while (true) {
    if (child.exitCode !== null) throw new Error(`the server ended with ${child.exitCode}`)
    try {
      const res = await fetch(`${API}/api/health`)
      if (res.ok) break
    } catch {
      await sleep(2)
    }
  }
  const ms = performance.now() - started
  const stop = () => new Promise((done) => (child.once("exit", done), child.kill()))
  /** Resident memory in MB: now, the most it has been, and the part of now that is the program's own: the rest is
   *  files the system holds anyway and can take back, the mapped database once for every connection that read it. */
  const memory = () => {
    const status = readFileSync(`/proc/${child.pid}/status`, "utf8")
    const mb = (name) => Math.round(Number(new RegExp(`${name}:\\s+(\\d+)`).exec(status)[1]) / 1024)
    return { now: mb("VmRSS"), peak: mb("VmHWM"), own: mb("RssAnon") }
  }
  return { ms, stop, memory }
}

export function stats(samples) {
  const sorted = [...samples].sort((a, b) => a - b)
  const at = (q) => sorted[Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1)]
  return { n: sorted.length, median: at(0.5), p95: at(0.95) }
}

const number = (v) => (v === undefined ? "–" : v < 10 ? v.toFixed(1) : String(Math.round(v)))

/** `rows`: name, old samples, new samples, and a note. Writes the JSON and the job's summary. */
export function report(out, file, title, rows, more = {}, summary = true) {
  const lines = [
    `### ${title}`,
    "",
    "| what | old median | old p95 | new median | new p95 | n | note |",
    "|---|--:|--:|--:|--:|--:|---|",
    ...rows.map((r) => {
      const [a, b] = [r.old?.length ? stats(r.old) : {}, r.new?.length ? stats(r.new) : {}]
      return `| ${r.name} | ${number(a.median)} | ${number(a.p95)} | ${number(b.median)} | ${number(b.p95)} | ${a.n ?? 0}/${b.n ?? 0} | ${r.note ?? ""} |`
    }),
    "",
  ]
  const text = lines.join("\n")
  console.log(text)
  writeFileSync(join(out, `${file}.md`), text)
  writeFileSync(join(out, `${file}.json`), JSON.stringify({ title, rows, ...more }, null, 1))
  if (summary && process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`)
}
