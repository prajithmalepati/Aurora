// Temporary: times Aurora's start on a Windows runner. Not part of the final tree.
import { spawn, execFileSync, execSync } from "node:child_process"
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync, openSync, readSync } from "node:fs"
import { join, resolve } from "node:path"

const [setup, oldSetup] = process.argv.slice(2).map((p) => resolve(p))
const LOCAL = process.env.LOCALAPPDATA
const work = resolve(process.env.RUNNER_TEMP, "measure")
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const quiet = (cmd) => { try { execSync(cmd, { stdio: "ignore" }) } catch { /* nothing to end */ } }
const stopAll = async () => { quiet("taskkill /F /IM Aurora.exe"); quiet("taskkill /F /IM aurora_server.exe"); await sleep(1500) }
const install = (exe, dir) => execFileSync(exe, ["/S", `/D=${dir}`], { windowsVerbatimArguments: true })
const version = (db) => { const b = Buffer.alloc(4), f = openSync(db, "r"); readSync(f, b, 0, 4, 60); return b.readUInt32BE() }

async function until(what, fn, ms = 120_000) {
  const end = Date.now() + ms
  for (;;) {
    try { const v = await fn(); if (v) return v } catch { /* not yet */ }
    if (Date.now() > end) throw new Error(`timed out: ${what}`)
    await sleep(15)
  }
}

/** A library as 2.1.0 writes it (schema 8), with 2,000 short files. */
async function makeOldLibrary() {
  const music = join(work, "music"), data = join(work, "v8")
  mkdirSync(music, { recursive: true }); mkdirSync(data, { recursive: true })
  const wav = Buffer.alloc(44 + 1600)
  wav.write("RIFF", 0); wav.writeUInt32LE(36 + 1600, 4); wav.write("WAVEfmt ", 8)
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22)
  wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(16000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34)
  wav.write("data", 36); wav.writeUInt32LE(1600, 40)
  for (let i = 0; i < 2000; i++) writeFileSync(join(music, `Artist ${i % 90} - Track ${i}.wav`), wav)
  const dir = join(work, "old-app")
  install(oldSetup, dir)
  const env = { ...process.env, AURORA_DATA_DIR: data, AURORA_DB_PATH: join(data, "aurora.db"), AURORA_PORT: "8123" }
  const server = spawn(join(dir, "backend", "aurora_server.exe"), [], { env, stdio: "ignore" })
  const api = "http://127.0.0.1:8123/api"
  await until("old server", async () => (await fetch(`${api}/health`)).ok)
  const res = await fetch(`${api}/scan`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ folder_path: music }) })
  console.log("scan", res.status, (await res.text()).slice(0, 200))
  await sleep(5000)
  server.kill()
  await sleep(1500)
  execFileSync(join(dir, "uninstall.exe"), ["/S"])
  await sleep(5000)
  console.log("old library: schema", version(join(data, "aurora.db")))
  return data
}

/** Writes the time at which a window of Aurora's can be seen. */
function windowWatch() {
  const script = `[Console]::Out.WriteLine('ready')
while ($true) { if (Get-Process Aurora -ea 0 | Where-Object { $_.MainWindowHandle -ne 0 }) { [Console]::Out.WriteLine([DateTimeOffset]::Now.ToUnixTimeMilliseconds()); break }
Start-Sleep -Milliseconds 15 }`
  const ps = spawn("powershell", ["-NoProfile", "-Command", script], { stdio: ["ignore", "pipe", "inherit"] })
  let out = ""
  ps.stdout.on("data", (d) => (out += d))
  return {
    ready: () => until("watcher", () => out.includes("ready")),
    seen: () => until("window", () => Number(out.split(/\r?\n/)[1]) || 0),
    end: () => ps.kill(),
  }
}

async function inPage(expression) {
  const target = await until("page", async () =>
    (await (await fetch("http://127.0.0.1:9333/json/list")).json()).find((t) => t.type === "page" && t.url.includes("tauri")))
  // the first document can be replaced under the question: ask again then
  return until("answer of the page", async () => {
    const ws = new WebSocket(target.webSocketDebuggerUrl)
    await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = no })
    const answer = new Promise((ok, no) => { ws.onmessage = (m) => ok(JSON.parse(m.data)); ws.onclose = no })
    ws.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression, awaitPromise: true, returnByValue: true } }))
    const reply = await answer
    ws.close()
    return reply.result?.result?.value
  })
}

async function start(exe, data, ready) {
  const watch = windowWatch()
  await watch.ready()
  const env = {
    ...process.env,
    AURORA_DATA_DIR: data, AURORA_DB_PATH: join(data, "aurora.db"), AURORA_PLAYLIST_IMAGES_DIR: join(data, "playlist_images"),
  }
  const pressed = Date.now()
  spawn(exe, [], { env, detached: true, stdio: "ignore" }).unref()
  const seen = await watch.seen()
  const page = await inPage(`new Promise((done) => { const look = () => {
    if (!document.getElementById("boot") && document.querySelector(${JSON.stringify(ready)})) {
      const p = performance.getEntriesByType("paint")[0]
      done({ list: Date.now(), paint: p ? performance.timeOrigin + p.startTime : 0 })
    } else setTimeout(look, 10)
  }; look() })`)
  watch.end()
  await sleep(3000)
  quiet("taskkill /IM Aurora.exe")
  await sleep(3000)
  await stopAll()
  return { window: seen - pressed, paint: Math.round(page.paint - pressed), list: page.list - pressed }
}

// (Node shortens this wait for itself, so ask .NET, which connects as other programs do)
const refused = execSync(`powershell -NoProfile -Command "(Measure-Command { try { [Net.Sockets.TcpClient]::new().Connect('127.0.0.1', 1) } catch {} }).TotalMilliseconds"`)
console.log("a connection to a closed port is refused after", refused.toString().trim(), "ms")
try { console.log(execSync('powershell -NoProfile -Command "(Get-MpComputerStatus).RealTimeProtectionEnabled"').toString().trim(), "= Defender real-time protection") } catch { /* no Defender */ }
rmSync(work, { recursive: true, force: true })
mkdirSync(work, { recursive: true })
const old = await makeOldLibrary()
const dir = join(work, "app"), exe = join(dir, "Aurora.exe")
/** The server alone: how long until it answers. Node notices a closed port at once. */
async function serverAlone(data) {
  const env = { ...process.env, AURORA_DATA_DIR: data, AURORA_DB_PATH: join(data, "aurora.db"), AURORA_PORT: "8124" }
  const t = Date.now()
  const server = spawn(join(dir, "backend", "aurora_server.exe"), [], { env, stdio: "ignore" })
  await until("server alone", async () => (await fetch("http://127.0.0.1:8124/api/health")).ok)
  const took = Date.now() - t
  server.kill()
  await sleep(1500)
  return took
}
const rows = []
const log = join(LOCAL, "app.aurora.music", "logs", "aurora.log")
const showLog = () => existsSync(log) && console.log(readFileSync(log, "utf8").split("\n").slice(-40).join("\n"))
process.on("uncaughtException", async (e) => {
  console.log(e.message)
  showLog()
  try { console.log(await (await fetch("http://127.0.0.1:9333/json/list")).text()) } catch (x) { console.log("no debugging port:", x.message) }
  quiet('tasklist /V /FI "IMAGENAME eq Aurora.exe"')
  console.log(execSync("tasklist /V").toString().split("\n").filter((l) => /aurora|webview/i.test(l)).join("\n"))
  await stopAll()
  process.exit(1)
})
for (let round = 1; round <= 3; round++) {
  await stopAll()
  if (existsSync(exe)) { execFileSync(join(dir, "uninstall.exe"), ["/S"]); await sleep(5000) }
  rmSync(join(LOCAL, "app.aurora.music"), { recursive: true, force: true })
  install(setup, dir)
  const alone = join(work, `alone${round}`), aloneOld = join(work, `alone-old${round}`)
  mkdirSync(alone); cpSync(old, aloneOld, { recursive: true })
  const first = await serverAlone(alone)
  console.log(`RESULT server alone, round ${round}: fresh ${first}, again ${await serverAlone(alone)}, upgrade ${await serverAlone(aloneOld)}, again ${await serverAlone(aloneOld)} ms`)
  execFileSync(join(dir, "uninstall.exe"), ["/S"])
  await sleep(5000)
  install(setup, dir)
  const fresh = join(work, `fresh${round}`), upgrade = join(work, `up${round}`)
  mkdirSync(fresh); cpSync(old, upgrade, { recursive: true })
  rows.push({ round, case: "first after install (empty)", ...(await start(exe, fresh, ".first-start")) })
  rows.push({ round, case: "second start (empty)", ...(await start(exe, fresh, ".first-start")) })
  rows.push({ round, case: "schema 8 upgrade (2000)", ...(await start(exe, upgrade, "tr[data-at]")) })
  rows.push({ round, case: "second start (2000)", ...(await start(exe, upgrade, "tr[data-at]")) })
  console.log("schema after", version(join(upgrade, "aurora.db")))
}
console.table(rows)
for (let round = 1; round <= 3; round++) {
  await stopAll()
  execFileSync(join(dir, "uninstall.exe"), ["/S"]); await sleep(5000)
  const press = join(import.meta.dirname, "installer.ps1")
  try { console.log(execFileSync("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", press, setup], { timeout: 300_000 }).toString().trim()) }
  catch (e) { console.log("installer not measured:", String(e.stdout ?? ""), String(e.stderr ?? e.message).slice(0, 600)) }
  await sleep(3000)
}
install(setup, dir)
console.log("RESULT ms from the start of the program (median of 3): window seen | first paint | list usable")
for (const name of new Set(rows.map((r) => r.case))) {
  const median = (k) => rows.filter((r) => r.case === name).map((r) => r[k]).sort((a, b) => a - b)[1]
  console.log(`RESULT ${name}: ${median("window")} | ${median("paint")} | ${median("list")}`)
}
showLog()
