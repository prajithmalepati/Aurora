// drive.mjs <apk> <songs> <out>: on a running emulator, install Aurora and let Android's player work through the
// window's queue with the screen off; each time the screen wakes, say what window, player and library hold.
import { execFileSync } from "node:child_process"
import { writeFileSync } from "node:fs"
import { APP, adb, api, click, connect, into, key, log, out, page, sh, shot, sleep, socket, tapSystem, until } from "./lib.mjs"

const [apk, songsDir, dir] = process.argv.slice(2)
into(dir)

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
  // the window follows the player once it is seen: on a slow machine the lock screen can take its time to go
  log("awake, the page is", await page(`return document.visibilityState`))
  if (await until("the page is seen", `return document.visibilityState === "visible"`, 20)) await sleep(1.5)
}
async function store(body) {
  const done = await page(`const P = window.__auroraAndroid.player; const p = () => P.getState(); const S = window.__auroraAndroid.settings.getState(); const songs = window.__songs; ${body}; return true`)
  if (done !== true) log("the window did not take it:", done, body)
}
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
  await until("window", `return !!window.__auroraAndroid && !!document.querySelector(".first-folder, .night-bar, main")`)
  await sleep(4)
  shot("1-first-start")
  log("health:", await page(`return await (await fetch(window.__AURORA_BASE_URL__ + "/api/health")).text()`))
  log("chose folder:", await click(".first-folder"))
  await sleep(3)
  for (let i = 0; i < 3; i++) {
    if (await tapSystem(["permission_allow_button", "permission_allow_all_button"])) log("allowed a permission")
    await sleep(2)
  }
  if (await until("scan dialog", `return !!document.querySelector('[aria-label="Folders with music"] input:checked')`, 20)) {
    await sleep(2)
    log("scan pressed:", await click("[role=dialog] button[type=submit]"))
  }
  await until("five songs", `const r = await fetch(window.__AURORA_BASE_URL__ + "/api/songs", { headers: { "X-Aurora-Token": window.__AURORA_TOKEN__ } }); return (await r.json()).data?.length >= 5`)
  const songs = [...((await api("/songs")) ?? [])].sort((a, b) => a.title.localeCompare(b.title))
  for (const s of songs) window_ids[s.title] = s.id
  log("songs:", JSON.stringify(songs.map((s) => ({ id: s.id, title: s.title, art: s.album_art_path ?? null, rg: s.replaygain_track_gain, s: s.duration }))))
  await page(`window.__songs = ${JSON.stringify(songs)}; return true`)
  await sleep(6)
  log("library:", await click(".tab", "Library"))
  await sleep(2)
  log("all songs view:", await click(".night-drawer button", "All Songs"))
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
  // on a slow machine the third has been heard long enough by now too
  check(`songs 1 and 2 counted once each: ${after.counts}`, /^1,1,[01],0,0$/.test(after.counts.join()))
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

/** What lies over the page, and which page it is. */
const screen = () =>
  page(`const has = (s) => !!document.querySelector(s)
    return { menu: has('[role="menu"]'), queue: has("[data-side-panel][data-open]"), song: has(".night-now:not([inert])"), library: has(".night-drawer[data-open]"), page: document.querySelector(".night-main h1")?.textContent ?? null }`)
const resumed = () => sh("dumpsys activity activities").split("\n").find((l) => /ResumedActivity/.test(l))?.includes(APP) ?? false
async function backKey() {
  key("KEYCODE_BACK")
  await sleep(2.5)
  const now = await screen()
  log("Back →", JSON.stringify(now))
  return now
}
const openMenu = (text) =>
  page(`const e = [...document.querySelectorAll(".night-main *, [data-side-panel] *")].find((n) => !n.children.length && n.textContent === ${JSON.stringify(text)} && n.closest("[data-side-panel]")); if (!e) return false
    const r = e.getBoundingClientRect(); e.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: r.x + 4, clientY: r.y + 4 })); return true`)

async function phoneBack() {
  log("── Back")
  await store(`p().playSong(songs[0], songs)`)
  for (const entry of ["All Songs", "History"]) {
    await click(".tab", "Library")
    await sleep(2)
    await click(".night-drawer button", entry)
    await sleep(3)
  }
  await click(".tab", "Library")
  await sleep(2)
  check("the library is open", (await screen()).library)
  let now = await backKey()
  check("Back puts the library away, History stays", !now.library && now.page === "History")
  await click('[aria-label="Open Now Playing"]')
  await sleep(2)
  await click('[aria-label="Open queue"]')
  await sleep(2)
  log("menu in the queue:", await openMenu("Tone 2"))
  await sleep(2)
  now = await screen()
  check(`menu, queue and song page are open: ${JSON.stringify(now)}`, now.menu && now.queue && now.song)
  now = await backKey()
  check("1: the menu closes", !now.menu && now.queue && now.song)
  now = await backKey()
  check("2: the queue closes", !now.queue && now.song)
  now = await backKey()
  check("3: the song page closes", !now.song && now.page === "History")
  now = await backKey()
  check("4: the page before", now.page === "All Songs")
  for (let i = 0; i < 6 && resumed(); i++) await backKey()
  check("at the first page Back leaves the app", !resumed())
  await sleep(4)
  check("and the music plays on", sounding(app) === "sounding")
  sh(`am start -W -n ${APP}/.MainActivity`)
  await sleep(4)
  check("the app comes back as it was", resumed() && !!(await screen()).page)
}

const processes = () => sh(`ps -A -o PID,NAME | grep -E "${APP}|sandboxed_process|webview" | tr -s ' '`)
const renderer = () => processes().match(/(\d+) com\.google\.android\.webview:sandboxed_process\S*/)?.[1]

/** End the page's process as Android does when memory is short, asleep or on screen. */
async function endPage(asleep) {
  log(`── the page's process is ended, ${asleep ? "with the app out of sight" : "on screen"}`)
  await store(`p().playSong(songs[0], songs)`)
  await sleep(8)
  const playing = (await win()).song
  log("playing before:", playing)
  if (asleep) {
    key("KEYCODE_HOME")
    await sleep(3)
  }
  const main = sh(`pidof ${APP}`)
  const gone = renderer()
  socket.close()
  log("before:", processes().replace(/\n/g, " | "))
  log("kill the page's process", gone, sh(`kill -9 ${gone}`))
  await sleep(8)
  log("after:", processes().replace(/\n/g, " | "))
  check("the app's process is the same", sh(`pidof ${APP}`) === main)
  check("the music plays on", sounding(app) === "sounding")
  if (asleep) sh(`am start -W -n ${APP}/.MainActivity`)
  await sleep(6)
  shot(asleep ? "7-page-back-after-sleep" : "7-page-back")
  await connect()
  await until("window after the kill", `return !!window.__auroraAndroid?.player.getState().currentSong`)
  check(`a new page process (${renderer()})`, !!renderer() && renderer() !== gone)
  await sleep(3)
  const now = await look("page back ")
  together(now, playing)
  await page(`window.__songs = [...(await (await fetch(window.__AURORA_BASE_URL__ + "/api/songs", { headers: { "X-Aurora-Token": window.__AURORA_TOKEN__ } })).json()).data].sort((a, b) => a.title.localeCompare(b.title)); return true`)
}

async function killed() {
  socket.close()
  log("root:", adb("root"))
  await sleep(5)
  // the debugger's line went with it
  await connect()
  await endPage(false)
  await endPage(true)
  // Back still works in the new activity
  for (let i = 0; i < 6 && resumed(); i++) await backKey()
  check("after that, Back still leaves the app", !resumed())
}

async function reload() {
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
}

try {
  await setUp()
  for (const part of [wakeTest, buttons, edits, repeats, cuts, sleepTimers, secrets, reload, phoneBack, killed]) {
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
  if (failures) process.exitCode = 1
} catch (e) {
  log("DRIVER FAILED:", e.stack)
  shot("failed")
  process.exitCode = 1
}
writeFileSync(`${out}/logcat.txt`, adb("logcat", "-d", "-v", "time").split("\n").filter((l) => /aurora|Aurora|chromium|Tauri|AudioHardening|ForegroundService|AndroidRuntime|DEBUG|media3|ExoPlayer|RustStdout|server:/i.test(l)).slice(-6000).join("\n"))
socket?.close()
process.exit(process.exitCode ?? 0)
