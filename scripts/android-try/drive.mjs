// drive.mjs <apk> <songs> <out>: on a running emulator, install Aurora and let Android's player work through the
// window's queue with the screen off; each time the screen wakes, say what window, player and library hold.
import { execFileSync } from "node:child_process"
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs"

const [apk, songsDir, out] = process.argv.slice(2)
const APP = "app.aurora.music"
mkdirSync(out, { recursive: true })

const sleep = (s) => new Promise((done) => setTimeout(done, s * 1000))
const started = Date.now()
function log(...parts) {
  const line = `[${((Date.now() - started) / 1000).toFixed(1).padStart(7)}] ${parts.join(" ")}`
  console.log(line)
  appendFileSync(`${out}/run.log`, `${line}\n`)
}
function adb(...args) {
  try {
    return execFileSync("adb", args, { encoding: "utf8", maxBuffer: 1 << 28, timeout: 120000 }).trim()
  } catch (e) {
    return `adb failed: ${String(e.stderr || e.message).trim().slice(0, 300)}`
  }
}
const sh = (command) => adb("shell", command)
const shot = (name) => writeFileSync(`${out}/${name}.png`, execFileSync("adb", ["exec-out", "screencap", "-p"], { maxBuffer: 1 << 28 }))
const key = (code) => sh(`input keyevent ${code}`)

// ── the window, through the debugger every web view offers ──
let socket
let seq = 0
const waiting = new Map()
async function connect() {
  let name
  for (let i = 0; i < 60 && !name; i++) {
    name = sh("cat /proc/net/unix").match(/webview_devtools_remote_\d+/)?.[0]
    if (!name) await sleep(1)
  }
  adb("forward", "tcp:9222", `localabstract:${name}`)
  const pages = await (await fetch("http://127.0.0.1:9222/json")).json()
  socket = new WebSocket(pages.find((p) => p.type === "page").webSocketDebuggerUrl)
  await new Promise((done, fail) => Object.assign(socket, { onopen: done, onerror: fail }))
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data)
    if (message.method === "Runtime.consoleAPICalled" || message.method === "Runtime.exceptionThrown") {
      const p = message.params
      // a plain object has only a preview
      const read = (a) => a?.value ?? a?.preview?.properties?.map((q) => `${q.name}=${q.value}`).join(" ") ?? a?.description
      const text = p.args?.map(read).join(" ") ?? read(p.exceptionDetails?.exception) ?? p.exceptionDetails?.text
      appendFileSync(`${out}/console.log`, `${((Date.now() - started) / 1000).toFixed(1)} ${p.type ?? "exception"} ${text}\n`)
    }
    waiting.get(message.id)?.(message)
  }
  send("Runtime.enable", {})
}
function send(method, params = {}) {
  const id = ++seq
  socket.send(JSON.stringify({ id, method, params }))
  return new Promise((done) => {
    const timer = setTimeout(() => done({ timeout: true }), 8000)
    waiting.set(id, (m) => (clearTimeout(timer), waiting.delete(id), done(m)))
  })
}
/** Run `body` (an async function body) in the window. */
async function page(body) {
  const m = await send("Runtime.evaluate", { expression: `(async () => { ${body} })()`, awaitPromise: true, returnByValue: true, userGesture: true })
  if (m.timeout) return "no answer from the window"
  if (m.result?.exceptionDetails) return `error: ${m.result.exceptionDetails.exception?.description?.split("\n")[0]}`
  return m.result?.result?.value
}
async function until(what, body, seconds = 60) {
  for (let i = 0; i < seconds * 2; i++) {
    const value = await page(body)
    if (value && !String(value).startsWith("error")) return value
    await sleep(0.5)
  }
  log(`NOT SEEN: ${what}`)
  shot(`missing-${what.replace(/\W+/g, "-")}`)
  return null
}
const api = (path) =>
  page(`const r = await fetch(window.__AURORA_BASE_URL__ + "/api${path}", { headers: { "X-Aurora-Token": window.__AURORA_TOKEN__ } }); return (await r.json()).data`)
const click = (selector, text = "") =>
  page(`const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find((e) => e.textContent.includes(${JSON.stringify(text)})); el?.click(); return !!el`)

/** Tap a button of a system dialog, found by its resource id. */
async function tapSystem(ids) {
  sh("uiautomator dump /sdcard/ui.xml")
  const xml = sh("cat /sdcard/ui.xml")
  for (const id of ids) {
    const b = xml.match(new RegExp(`resource-id="[^"]*:id/${id}"[^>]*bounds="\\[(\\d+),(\\d+)\\]\\[(\\d+),(\\d+)\\]"`))
    if (b) {
      sh(`input tap ${(+b[1] + +b[3]) >> 1} ${(+b[2] + +b[4]) >> 1}`)
      return true
    }
  }
  return false
}

// ── what window, player, phone and library say ──
function uid() {
  return sh(`dumpsys package ${APP}`).match(/(?:userId|appId)=(\d+)/)?.[1]
}
function sessionState() {
  const all = sh("dumpsys media_session")
  const mine = all.split(/\n(?=\s{4}\S)/).filter((block) => block.includes(APP)).join("\n")
  const state = mine.match(/state=PlaybackState \{state=(\w+)\(?(\d*)\)?, position=(\d+)/)
  const title = mine.match(/description=([^,\n]*)/)?.[1]
  return state ? `${state[1]} ${title ?? ""} at ${(state[3] / 1000).toFixed(0)}s` : "no session"
}
function sounding(app) {
  const lines = sh("dumpsys audio").split("\n").filter((l) => l.includes("AudioPlaybackConfiguration") && l.includes(`u/pid:${app}/`))
  return lines.some((l) => l.includes("state:started")) ? "sounding" : "silent"
}
const win = () =>
  page(`const p = window.__auroraAndroid.player.getState(); return { song: p.currentSong?.title ?? null, at: Math.round(p.seek), playing: p.isPlaying, index: p.queueIndex, queue: p.queue.map((s) => s.title.slice(-1)).join(""), sleep: p.sleepTimer?.mode ?? null }`)
async function counts() {
  const songs = (await api("/songs")) ?? []
  return [...songs].sort((a, b) => a.title.localeCompare(b.title)).map((s) => s.play_count ?? 0)
}
let app
let failures = 0
async function look(label) {
  // one after the other in one turn of the page, so that no time passes between the two places
  const both = await page(`const s = await window.__TAURI_INTERNALS__.invoke("plugin:aurora-mobile|player_state"); const p = window.__auroraAndroid.player.getState()
    return { window: { song: p.currentSong?.title ?? null, at: Math.round(p.seek), playing: p.isPlaying, index: p.queueIndex, queue: p.queue.map((s) => s.title.slice(-1)).join(""), sleep: p.sleepTimer?.mode ?? null },
      player: { key: s.key, at: Math.round(s.positionMs / 1000), playing: s.playing, ended: s.ended, slept: s.slept, volume: Math.round(s.volume * 1000) / 1000, waiting: s.listens.filter((l) => !l.done).length + "+" + s.listens.filter((l) => l.done).length } }`)
  const state = { ...both, counts: await counts() }
  log(label, "|", JSON.stringify(state.window), "|", JSON.stringify(state.player), "| phone:", sessionState(), sounding(app), "| counted", state.counts.join(","))
  return state
}
function check(what, good) {
  if (!good) failures++
  log(good ? "  ok  " : "  FAIL", what)
}
/** Window and player on the same song, at the same place. */
function together({ window: w, player: p }, title) {
  check(`window and player on ${title}`, w.song === title && p.key?.startsWith(window_ids[title] + "#"))
  check(`same place (window ${w.at}s, player ${p.at}s) and both ${p.playing ? "playing" : "waiting"}`, Math.abs(w.at - p.at) <= 3 && w.playing === p.playing)
}
const window_ids = {}

async function dark(seconds, what) {
  key("KEYCODE_SLEEP")
  log(`SCREEN OFF ${seconds} s: ${what}`)
  await sleep(seconds)
}
async function wake() {
  key("KEYCODE_WAKEUP")
  sh("wm dismiss-keyguard")
  await sleep(4)
  log("awake")
}
const store = (body) => page(`const P = window.__auroraAndroid.player; const p = () => P.getState(); const S = window.__auroraAndroid.settings.getState(); const songs = window.__songs; ${body}; return true`)
const press = async (command, then = 4) => {
  sh(`cmd media_session dispatch ${command}`)
  log("lock screen button:", command)
  await sleep(then)
}

async function setUp() {
  log("Android", sh("getprop ro.build.version.release"), "API", sh("getprop ro.build.version.sdk"))
  log("install:", adb("install", "-r", apk))
  log("push:", adb("push", `${songsDir}/.`, "/sdcard/Music/"))
  sh("content call --uri content://media --method scan_volume --arg external_primary")
  sh("logcat -G 16M")
  sh("logcat -c")
  sh("locksettings set-disabled false")
  sh("cmd media_session volume --stream 3 --set 15")
  sh(`am start -W -n ${APP}/.MainActivity`)
  await connect()
  await until("window", `return !!window.__auroraAndroid && !!document.querySelector(".first-sleeve, .night-bar, main")`)
  await sleep(4)
  shot("1-first-start")
  log("health:", await page(`return await (await fetch(window.__AURORA_BASE_URL__ + "/api/health")).text()`))
  log("chose folder:", await click(".first-sleeve"))
  await sleep(3)
  for (let i = 0; i < 3; i++) {
    if (await tapSystem(["permission_allow_button", "permission_allow_all_button"])) log("allowed a permission")
    await sleep(2)
  }
  if (await until("scan dialog", `return !!document.querySelector("#scan-path")`, 20)) {
    await sleep(2)
    log("scan pressed:", await click("[role=dialog] button[type=submit]"))
  }
  await until("five songs", `const r = await fetch(window.__AURORA_BASE_URL__ + "/api/songs", { headers: { "X-Aurora-Token": window.__AURORA_TOKEN__ } }); return (await r.json()).data?.length >= 5`)
  const songs = [...((await api("/songs")) ?? [])].sort((a, b) => a.title.localeCompare(b.title))
  for (const s of songs) window_ids[s.title] = s.id
  log("songs:", JSON.stringify(songs.map((s) => ({ id: s.id, title: s.title, art: s.album_art_path ?? null, rg: s.replaygain_track_gain, s: s.duration }))))
  await page(`window.__songs = ${JSON.stringify(songs)}; return true`)
  await sleep(6)
  log("all songs view:", await click("button, a, [role=button]", "All Songs"))
  await sleep(3)
  shot("2-list")
  app = uid()
}

async function wakeTest() {
  log("── two songs pass in the dark")
  await store(`S.setReplaygainMode("track"); S.setContinuePlayback(false); p().playSong(songs[0], songs)`)
  await sleep(6)
  await look("screen on ")
  shot("3-playing")
  await click('[aria-label="Open Now Playing"]')
  await sleep(3)
  shot("4-song-page")
  key("KEYCODE_SLEEP")
  await sleep(2)
  key("KEYCODE_WAKEUP")
  await sleep(3)
  shot("5-lock-screen-picture")
  sh("wm dismiss-keyguard")
  await sleep(2)
  await dark(100, "first join")
  sh("dumpsys battery unplug")
  log("forced deep idle:", sh("dumpsys deviceidle force-idle"))
  await dark(60, "deep idle, second join")
  sh("dumpsys deviceidle unforce")
  sh("dumpsys battery reset")
  await wake()
  const after = await look("woken     ")
  together(after, "Tone 3")
  await sleep(3)
  together(await look("3 s later "), "Tone 3")
  check(`songs 1 and 2 counted once each: ${after.counts}`, after.counts.join() === "1,1,0,0,0")
  check(`song 3 is played at its loudness (${after.player.volume})`, Math.abs(after.player.volume - 0.7 * 0.501) < 0.01)
  sh("cmd statusbar expand-notifications")
  await sleep(2)
  shot("6-notification")
  sh("cmd statusbar collapse")
}

async function buttons() {
  log("── the lock screen's buttons, then wake")
  await dark(3, "pause")
  await press("pause")
  await wake()
  let now = await look("after pause")
  together(now, "Tone 3")
  check("paused", !now.window.playing)
  await dark(3, "next, previous, next, play")
  await press("next")
  await press("play")
  await press("next", 1)
  await press("previous")
  await wake()
  now = await look("after next, play, next, previous")
  // previous within the first 3 seconds goes back a song
  together(now, "Tone 4")
  await dark(3, "previous, later in the song")
  await press("previous")
  await wake()
  now = await look("after a late previous")
  together(now, "Tone 4")
  check(`the song began again (${now.window.at}s)`, now.window.at < 12)
  await dark(3, "call")
  adb("emu", "gsm", "call", "5551234")
  await sleep(6)
  log("ringing:", sessionState(), sounding(app))
  check("silent while it rings", sounding(app) === "silent")
  adb("emu", "gsm", "accept", "5551234")
  await sleep(4)
  adb("emu", "gsm", "cancel", "5551234")
  await sleep(6)
  log("call over:", sessionState(), sounding(app))
  check("sounds again after the call", sounding(app) === "sounding")
  await wake()
}

async function edits() {
  log("── the queue edited, then dark")
  await store(`p().playSong(songs[0], songs)`)
  await sleep(4)
  // song 2 taken out, song 5 moved up behind the first
  await store(`p().removeFromQueue(1, { quiet: true }); p().reorderQueue(3, 1)`)
  await sleep(2)
  let now = await look("edited    ")
  check("queue is 1,5,3,4 and song 1 goes on", now.window.queue === "1534" && now.window.at >= 4)
  await dark(75, "into what follows the first")
  await wake()
  now = await look("woken     ")
  together(now, "Tone 5")

  log("── shuffle")
  await store(`p().playSong(songs[0], songs); p().toggleShuffle(); p().jumpTo(0)`)
  await sleep(3)
  const order = (await win()).queue
  await dark(78, `shuffled order ${order}`)
  await wake()
  now = await look("woken     ")
  together(now, `Tone ${order[1]}`)
}

async function repeats() {
  log("── repeat one")
  const before = await counts()
  await store(`p().playSong(songs[3], songs); P.setState({ repeatMode: "one" })`)
  await dark(160, "one song twice and a bit")
  await wake()
  let now = await look("woken     ")
  together(now, "Tone 4")
  check(`counted twice more: ${before} → ${now.counts}`, now.counts[3] - before[3] === 2)

  log("── repeat all")
  await store(`P.setState({ repeatMode: "all" }); p().jumpTo(4)`)
  await dark(80, "over the end of the queue")
  await wake()
  now = await look("woken     ")
  together(now, "Tone 1")
  await store(`P.setState({ repeatMode: "none" })`)
}

async function cuts() {
  log("── a cut song")
  const before = await counts()
  await store(`const cut = { ...songs[1], start_time_ms: 30000, end_time_ms: 62000 }; p().playSong(cut, [cut, songs[2]])`)
  await sleep(5)
  let now = await look("screen on ")
  check(`starts at its cut (window ${now.window.at}s)`, now.window.at >= 30 && now.window.at < 42)
  await dark(36, "past the cut end")
  await wake()
  now = await look("woken     ")
  together(now, "Tone 3")
  check(`the cut song counted by its length: ${before} → ${now.counts}`, now.counts[1] - before[1] === 1)
}

async function sleepTimers() {
  log("── sleep timer: end of track")
  await store(`p().playSong(songs[1], songs); p().setSleepTimer({ mode: "end-of-track" })`)
  await dark(90, "the song ends in the dark")
  await wake()
  let now = await look("woken     ")
  check("stopped at the end of the same song, timer gone", now.window.song === "Tone 2" && !now.window.playing && !now.player.playing && now.window.sleep === null && now.window.at >= 74)

  log("── sleep timer: minutes")
  await store(`p().playSong(songs[0], songs); p().setSleepTimer({ mode: "minutes", endsAt: Date.now() + 30000 })`)
  await dark(55, "the timer runs out in the dark")
  log("in the dark:", sessionState(), sounding(app))
  await wake()
  now = await look("woken     ")
  check(`stopped near 30 s (window ${now.window.at}s), timer gone`, !now.window.playing && !now.player.playing && now.window.sleep === null && now.window.at >= 27 && now.window.at <= 36)
}

/** The server's key must be nowhere another app or a log reader can see it. */
async function secrets() {
  log("── the server's key")
  await store(`p().playSong(songs[0], songs)`)
  await sleep(8)
  const { token, port } = await page(`return { token: window.__AURORA_TOKEN__, port: new URL(window.__AURORA_BASE_URL__).port }`)
  for (const [name, command] of [
    ["logcat, all of it", "logcat -d"],
    ["media session", "dumpsys media_session"],
    ["notifications", "dumpsys notification --noredact"],
    ["services", "dumpsys activity services"],
    ["activities and intents", "dumpsys activity"],
    ["audio", "dumpsys audio"],
  ]) {
    const text = sh(command)
    check(`no key in ${name} (${text.length} characters, ${text.split(APP).length - 1} lines of ours)`, token.length > 20 && !text.includes(token))
  }
  // the adb shell stands for any other program on the phone
  const ask = (path) => sh(`(printf 'GET ${path} HTTP/1.1\\r\\nHost: 127.0.0.1\\r\\nConnection: close\\r\\n\\r\\n'; sleep 2) | toybox nc -w 3 127.0.0.1 ${port}`).replace(/\r/g, "").split("\n").filter((l) => /^HTTP|^\{/.test(l)).join(" ").slice(0, 120)
  for (const path of ["/api/health", "/api/songs", `/api/songs/${window_ids["Tone 1"]}/stream`]) log("another program asks", path, "→", ask(path))
  log("another program starts the player:", sh(`am startservice -n ${APP}/app.aurora.mobile.Media3Service 2>&1; true`).split("\n").filter((l) => /Error|Exception|Permission/i.test(l)).join(" ").slice(0, 200))
}

async function reloadAndKill() {
  log("── the page reloads while music plays")
  await store(`p().playSong(songs[0], songs)`)
  await sleep(12)
  await page(`location.reload(); return true`)
  await sleep(8)
  await until("window again", `return !!window.__auroraAndroid?.player.getState().currentSong`)
  await page(`window.__songs = [...(await (await fetch(window.__AURORA_BASE_URL__ + "/api/songs", { headers: { "X-Aurora-Token": window.__AURORA_TOKEN__ } })).json()).data].sort((a, b) => a.title.localeCompare(b.title)); return true`)
  const now = await look("reloaded  ")
  together(now, "Tone 1")
  check("still sounding, and further on", now.window.at >= 15 && sounding(app) === "sounding")

  log("── the page's process is killed")
  log("root:", adb("root"))
  await sleep(3)
  const processes = () => sh(`ps -A -o PID,NAME | grep -E "${APP}|sandboxed_process|webview" | tr -s ' '`)
  log("before:", processes().replace(/\n/g, " | "))
  const renderer = processes().match(/(\d+) com\.google\.android\.webview:sandboxed_process\S*/)?.[1]
  const main = sh(`pidof ${APP}`)
  log("kill the page's process", renderer, sh(`kill -9 ${renderer}`))
  await sleep(10)
  log("after:", processes().replace(/\n/g, " | "))
  log("the app's process:", sh(`pidof ${APP}`) === main ? "same" : "gone or new", "|", sessionState(), sounding(app))
  shot("7-page-killed")
  socket.close()
  sh(`am force-stop ${APP}`)
  await sleep(2)
  sh(`am start -W -n ${APP}/.MainActivity`)
  await connect()
  await until("window after the kill", `return !!window.__auroraAndroid`)
  await sleep(10)
  await look("opened again")
  shot("8-opened-again")
}

try {
  await setUp()
  for (const part of [wakeTest, buttons, edits, repeats, cuts, sleepTimers, secrets, reloadAndKill]) {
    try {
      await part()
    } catch (e) {
      failures++
      log("  FAIL part", part.name, e.stack)
      shot(`failed-${part.name}`)
      await wake()
    }
  }
  log("FAILED CHECKS:", failures)
} catch (e) {
  log("DRIVER FAILED:", e.stack)
  shot("failed")
  process.exitCode = 1
}
writeFileSync(`${out}/logcat.txt`, adb("logcat", "-d", "-v", "time").split("\n").filter((l) => /aurora|Aurora|chromium|Tauri|AudioHardening|ForegroundService|AndroidRuntime|DEBUG|media3|ExoPlayer|RustStdout|server:/i.test(l)).slice(-6000).join("\n"))
socket?.close()
process.exit(process.exitCode ?? 0)
