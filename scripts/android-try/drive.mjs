// drive.mjs <way> <apk> <songs> <out>: on a running emulator, install Aurora, take the pictures, and let it play with
// the screen off. way: web (the web view's sound), rust (our engine) or media3 (Android's player); with -awake the web
// view's pause is undone while music plays.
import { execFileSync } from "node:child_process"
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs"

const [variant, apk, songsDir, out] = process.argv.slice(2)
const [way, awake] = variant.split("-")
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

// ── what the phone says about the sound ──
function uid() {
  return sh(`dumpsys package ${APP}`).match(/(?:userId|appId)=(\d+)/)?.[1]
}
function sessionState() {
  const all = sh("dumpsys media_session")
  const mine = all.split(/\n(?=\s{4}\S)/).filter((block) => block.includes(APP))
  const state = mine.join("\n").match(/state=PlaybackState \{state=(\w+)\(?(\d*)\)?, position=(\d+)/)
  return state ? `session state=${state[1]}${state[2] ? `(${state[2]})` : ""} at ${(state[3] / 1000).toFixed(0)}s` : "no session"
}
function players(app) {
  const lines = sh("dumpsys audio").split("\n").filter((l) => l.includes("AudioPlaybackConfiguration") && l.includes(`u/pid:${app}/`))
  return lines.map((l) => `${l.match(/type:(\S+)/)?.[1]}:${l.match(/state:(\w+)/)?.[1]}`).join(" ") || "no players"
}
function cpu() {
  return sh("top -b -n 1 -q -o PID,%CPU,NAME")
    .split("\n")
    .filter((l) => /aurora|webview|sandboxed|audioserver|media\.swcodec/.test(l))
    .map((l) => l.trim().split(/\s+/).slice(1).join(" "))
    .join(" | ")
}
async function where() {
  if (way === "media3") return page(`return JSON.stringify(await window.__TAURI_INTERNALS__.invoke("plugin:aurora-mobile|media3_state"))`)
  return page(`const p = window.__auroraAndroid.player.getState(); return JSON.stringify({ song: p.currentSong?.title, at: Math.round(p.seek), playing: p.isPlaying, visible: document.visibilityState })`)
}
async function sample(app, label) {
  log(label, "|", await where(), "|", sessionState(), "|", players(app))
}

/** Note in the console what every audio element of the page is told and what it says back. */
const watchElements = () =>
  page(`localStorage.setItem("aurora-debug-audio", "1")
    const proto = HTMLMediaElement.prototype, play = proto.play
    const state = (a) => "ready " + a.readyState + " net " + a.networkState + " at " + a.currentTime.toFixed(1) + " " + document.visibilityState
    proto.play = function () {
      if (!this.__watched) { this.__watched = true; for (const e of ["loadstart", "canplay", "playing", "pause", "stalled", "suspend", "error", "ended"]) this.addEventListener(e, () => console.log("[element]", e, state(this))) }
      console.log("[element] play asked", state(this))
      return play.call(this).catch((e) => { console.log("[element] play refused", e.name, e.message); throw e })
    }
    return true`)

/** Start the five songs from `from`, the way under trial. */
async function play(from) {
  if (way === "media3") {
    return page(`const songs = window.__songs.slice(${from})
      const items = songs.map((s) => ({ url: window.__AURORA_BASE_URL__ + "/api/songs/" + s.id + "/stream?token=" + window.__AURORA_TOKEN__,
        title: s.title, artist: s.artist, gain: Math.min(1, Math.pow(10, (s.replaygain_track_gain ?? 0) / 20)) }))
      await window.__TAURI_INTERNALS__.invoke("plugin:aurora-mobile|media3_play", { items }); return "given"`)
  }
  return page(`window.__auroraAndroid.player.getState().playSong(window.__songs[${from}], window.__songs); return "asked"`)
}

async function main() {
  log("way", variant, "| Android", sh("getprop ro.build.version.release"), "API", sh("getprop ro.build.version.sdk"))
  log("web view:", sh("dumpsys webviewupdate").match(/Current WebView package[^\n]*/)?.[0] ?? "?")
  log("screen", sh("wm size"), sh("wm density"))
  log("install:", adb("install", "-r", apk))
  log("push:", adb("push", `${songsDir}/.`, "/sdcard/Music/"))
  sh("content call --uri content://media --method scan_volume --arg external_primary")
  sh("logcat -c")
  // Android 17 silences apps that have no right to be heard; make it say so
  // a lock screen to look at, and music loud enough for the recording
  sh("locksettings set-disabled false")
  sh("cmd media_session volume --stream 3 --set 15")
  log("audio hardening:", sh("cmd audio set-enable-hardening enable") || "on")

  for (const run of ["first ever", "second"]) {
    sh(`am force-stop ${APP}`)
    await sleep(2)
    const begun = Date.now()
    log(`start (${run}):`, sh(`am start -W -n ${APP}/.MainActivity`).match(/(TotalTime|Error)[^\n]*/)?.[0] ?? "?")
    await connect()
    await until("window", `return !!window.__auroraAndroid && !!document.querySelector(".first-sleeve, .night-bar, main")`)
    log(`window usable after about ${Date.now() - begun} ms (${run}; includes the debugger's connecting)`)
    log("page timing:", await page(`const n = performance.getEntriesByType("navigation")[0]; return "DOM ready " + Math.round(n.domContentLoadedEventEnd) + " ms, now " + Math.round(performance.now())`))
  }
  await sleep(4)
  shot("1-first-start")
  log("window:", await page(`return innerWidth + "x" + innerHeight + " css px, ratio " + devicePixelRatio + ", " + location.origin + ", " + navigator.userAgent`))
  log("health:", await page(`return await (await fetch(window.__AURORA_BASE_URL__ + "/api/health")).text()`))
  log("3D:", await page(`const c = [...document.querySelectorAll("canvas")].map((c) => c.width + "x" + c.height)
    const gl = document.createElement("canvas").getContext("webgl2"); const info = gl?.getExtension("WEBGL_debug_renderer_info")
    let frames = 0; const t = performance.now(); await new Promise((done) => { const f = () => { frames++; performance.now() - t < 3000 ? requestAnimationFrame(f) : done() }; f() })
    return "canvases " + (c.join(",") || "none") + " | webgl2 " + (gl ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : "no") + " | " + (frames / 3).toFixed(0) + " frames/s"`))

  // ── find the music, by the button a person would press ──
  log("chose folder:", await click(".first-sleeve"))
  await sleep(3)
  shot("2-permission")
  for (let i = 0; i < 3; i++) {
    if (await tapSystem(["permission_allow_button", "permission_allow_all_button"])) log("allowed a permission")
    await sleep(2)
  }
  for (const call of ['"check_permissions"', '"music_dir"']) {
    log(call, await page(`try { return JSON.stringify(await window.__TAURI_INTERNALS__.invoke("plugin:aurora-mobile|" + ${call})) } catch (e) { return "refused: " + (e?.message ?? JSON.stringify(e) ?? e) }`))
  }
  const offered = await until("scan dialog", `return !!document.querySelector("#scan-path")`, 15)
  if (offered) {
    log("folder offered:", await page(`return document.querySelector("#scan-path").value`))
    await sleep(2)
    shot("3-scan-dialog")
    log("scan pressed:", await click("[role=dialog] button[type=submit]"))
  } else {
    // go on without the window's button, so that the rest is still tried
    log("scan asked over the API:", await page(`const r = await fetch(window.__AURORA_BASE_URL__ + "/api/scan", { method: "POST", headers: { "X-Aurora-Token": window.__AURORA_TOKEN__, "Content-Type": "application/json" }, body: JSON.stringify({ folder_path: "/storage/emulated/0/Music" }) }); return r.status + " " + (await r.text()).slice(0, 300)`))
    await page(`localStorage.setItem("aurora-welcome-dismissed", "1"); location.reload(); return true`)
    await sleep(5)
    await until("window again", `return !!window.__auroraAndroid`)
  }
  await until("five songs", `const r = await fetch(window.__AURORA_BASE_URL__ + "/api/songs", { headers: { "X-Aurora-Token": window.__AURORA_TOKEN__ } }); return (await r.json()).data?.length >= 5`)
  const songs = (await api("/songs")) ?? []
  log("songs:", JSON.stringify(songs.map((s) => ({ title: s.title, path: s.file_path, art: s.album_art ?? s.album_art_path ?? null, rg: s.replaygain_track_gain, s: s.duration }))))
  log("words beside song 2:", JSON.stringify(await api(`/songs/${songs.find((s) => s.title === "Tone 2")?.id}/lyrics`))?.slice(0, 300))
  await page(`window.__songs = ${JSON.stringify([...songs].sort((a, b) => a.title.localeCompare(b.title)))}; return true`)
  await sleep(8)
  shot("4-after-scan")
  log("all songs view:", await click("button, a, [role=button]", "All Songs"))
  await sleep(4)
  shot("5-list")

  // ── play on with the screen off ──
  const app = uid()
  await page(`const s = window.__auroraAndroid.settings.getState(); s.setCrossfadeEnabled(false); s.setCrossfadeDuration(3); s.setReplaygainMode("track")
    s.setAudioEngine(${JSON.stringify(way === "rust" ? "native" : "web")}); window.__auroraAndroid.mirror = ${way !== "media3"}; window.__auroraAndroid.awake = ${awake === "awake"}; return true`)
  await watchElements()
  log("play:", await play(0))
  await sleep(6)
  await sample(app, "screen on ")
  shot("6-playing")
  log("now playing page:", await click('[aria-label="Open Now Playing"]'))
  await sleep(5)
  shot("7-song-page")
  log("3D on the song page:", await page(`return [...document.querySelectorAll("canvas")].map((c) => c.width + "x" + c.height + " shown " + getComputedStyle(c).display + "/" + getComputedStyle(c).visibility).join(", ") + " | reduced motion " + matchMedia("(prefers-reduced-motion: reduce)").matches`))
  key("KEYCODE_SLEEP")
  await sleep(2)
  key("KEYCODE_WAKEUP")
  await sleep(3)
  shot("8-lock-screen")
  sh("wm dismiss-keyguard")
  await sleep(2)
  key("KEYCODE_SLEEP")
  log("SCREEN OFF")
  const off = Date.now()
  let fading = false
  let doze = false
  while (Date.now() - off < 390_000) {
    await sleep(15)
    const t = Math.round((Date.now() - off) / 1000)
    await sample(app, `off ${String(t).padStart(3)} s`)
    if (!fading && t > 160 && way !== "media3") {
      fading = true
      log("crossfade on (3 s):", await page(`window.__auroraAndroid.settings.getState().setCrossfadeEnabled(true); return "yes"`))
    }
    if (!doze && t > 230) {
      doze = true
      sh("dumpsys battery unplug")
      log("forced deep idle:", sh("dumpsys deviceidle force-idle"))
      log("cpu:", cpu())
    }
  }
  log("awake?", sh("dumpsys power").match(/mWakefulness=\w+/)?.[0])
  sh("dumpsys deviceidle unforce")
  sh("dumpsys battery reset")

  // ── another song asked for in the dark, then a headset's buttons ──
  log("another song, screen off:", await play(2))
  await sleep(10)
  await sample(app, "other song ")
  for (const command of ["pause", "play", "next", "previous"]) {
    log("headset", command, sh(`cmd media_session dispatch ${command}`))
    await sleep(6)
    await sample(app, `after ${command}`)
  }
  key("KEYCODE_WAKEUP")
  sh("wm dismiss-keyguard")
  await sleep(3)
  sh("cmd statusbar expand-notifications")
  await sleep(3)
  shot("9-notifications")
  sh("cmd statusbar collapse")
  await sleep(2)

  // ── a call, with the screen off; then once more asking Android for the sound ──
  for (const focus of way === "media3" ? [false] : [false, true]) {
    await page(`window.__auroraAndroid.focus = ${focus}; return true`)
    log("call test, audio focus asked by us:", String(focus), "| play:", await play(focus ? 4 : 3))
    await sleep(8)
    key("KEYCODE_SLEEP")
    await sleep(3)
    await sample(app, "before call")
    log("focus held by:", sh("dumpsys audio").split("Audio Focus stack entries")[1]?.split("\n").slice(1, 4).join(" ").slice(0, 400) || "nobody")
    adb("emu", "gsm", "call", "5551234")
    await sleep(8)
    await sample(app, "ringing    ")
    adb("emu", "gsm", "accept", "5551234")
    await sleep(6)
    await sample(app, "in call    ")
    adb("emu", "gsm", "cancel", "5551234")
    await sleep(8)
    await sample(app, "call over  ")
    key("KEYCODE_WAKEUP")
    sh("wm dismiss-keyguard")
    await sleep(3)
  }
  log("hardening said:", sh("dumpsys audio | grep -i hardening | head -20") || "nothing")
}

try {
  await main()
} catch (e) {
  log("DRIVER FAILED:", e.stack)
  shot("failed")
  process.exitCode = 1
}
writeFileSync(`${out}/logcat.txt`, adb("logcat", "-d", "-v", "time").split("\n").filter((l) => /aurora|Aurora|chromium|Tauri|AudioHardening|ForegroundService|AndroidRuntime|DEBUG|media3|ExoPlayer|AAudio|RustStdout|server:/i.test(l)).slice(-4000).join("\n"))
socket?.close()
process.exit(process.exitCode ?? 0)
