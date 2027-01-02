// pictures.mjs <songs> <out> <apk> <handout apk>: a fresh install with a library of covers, every page as a phone shows
// it, upright and on its side; then whether the app that is handed out starts.
import { APP, adb, allowUntil, bright, click, connect, into, key, log, page, sh, shot, sleep, socket, until } from "./lib.mjs"

const [songsDir, dir, apk, handout] = process.argv.slice(2)
into(dir)
let failures = 0
function check(what, good) {
  if (!good) failures++
  log(good ? "  ok  " : "  FAIL", what)
}
const q = JSON.stringify
const call = (path, body) =>
  page(`const r = await fetch(window.__AURORA_BASE_URL__ + "/api${path}", { method: ${body ? '"POST"' : '"GET"'}, headers: { "X-Aurora-Token": window.__AURORA_TOKEN__, "Content-Type": "application/json" }${body ? `, body: ${q(q(body))}` : ""} }); return (await r.json()).data`)
async function tap(selector, text = "", wait = 2.5) {
  const found = await click(selector, text)
  if (!found) log("  not found:", selector, text)
  await sleep(wait)
  return found
}
async function picture(name) {
  await sleep(1.5)
  shot(name)
  log("picture", name)
}
const back = async (times = 1) => {
  for (let i = 0; i < times; i++) {
    key("KEYCODE_BACK")
    await sleep(1.5)
  }
}
const library = async (entry) => {
  await tap(".tab", "Library", 1.5)
  await tap(".night-drawer button", entry, 3)
}
/** A long press on a row's words. */
const hold = async (text) => {
  await page(`const e = [...document.querySelectorAll(".night-main *")].find((n) => !n.children.length && n.textContent === ${q(text)}); if (!e) return false
    const r = e.getBoundingClientRect(); e.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: r.x + 4, clientY: r.y + 4 })); return true`)
  await sleep(2)
}
/** A real tap, so that the keyboard opens as it does for a finger. */
async function finger(selector, ms = 0) {
  const at = await page(`const r = document.querySelector(${q(selector)})?.getBoundingClientRect(); return r && { x: Math.round((r.x + r.width / 2) * devicePixelRatio), y: Math.round((r.y + r.height / 2) * devicePixelRatio) }`)
  if (at?.x) sh(ms ? `input swipe ${at.x} ${at.y} ${at.x} ${at.y} ${ms}` : `input tap ${at.x} ${at.y}`)
  await sleep(3)
}
/** What the page was told of fingers, and which place of the bar it is at. */
const listen = () =>
  page(`window.__fingers = []; for (const name of ["pointerdown", "pointermove", "pointerup", "pointercancel", "click"]) addEventListener(name, (e) => window.__fingers.push(name.replace("pointer", "") + " " + Math.round(e.clientX) + "," + Math.round(e.clientY) + " " + (e.target.className || e.target.tagName)), true); return true`)
const told = () =>
  page(`const all = window.__fingers?.splice(0) ?? []; return document.querySelector(".tab[aria-current]")?.textContent + ": " + (all.length > 12 ? [...all.slice(0, 6), "… " + all.length + " …", ...all.slice(-5)] : all).join(" | ")`)
const clear = () =>
  page(`const s = getComputedStyle(document.documentElement), f = document.activeElement?.getBoundingClientRect()
    return { shape: document.documentElement.dataset.phone, width: innerWidth, height: innerHeight, top: s.getPropertyValue("--safe-top"), right: s.getPropertyValue("--safe-right"), bottom: s.getPropertyValue("--safe-bottom"), left: s.getPropertyValue("--safe-left"), keyboard: document.documentElement.hasAttribute("data-keyboard"), field: f && [Math.round(f.top), Math.round(f.bottom)] }`)
async function keyboard(name) {
  log("before the field:", await told())
  await finger(".view-search input")
  // the page hears of the keyboard a moment after the system has made it lower
  await until("the page knows of the keyboard", `return document.documentElement.hasAttribute("data-keyboard")`, 10)
  const now = await clear()
  log(name, q(now), await told())
  check(`${name}: the keyboard is open`, /mInputShown=true/.test(sh("dumpsys input_method")) && now.keyboard)
  check(`${name}: the field is in sight`, !!now.field && now.field[0] >= 0 && now.field[1] <= now.height)
  await picture(name)
  await back()
}

async function setUp() {
  log("install:", adb("install", "-r", apk), "clear:", sh(`pm clear ${APP}`))
  sh("rm -rf /sdcard/Music && mkdir -p /sdcard/Music")
  log("push:", adb("push", `${songsDir}/.`, "/sdcard/Music/"))
  sh("content call --uri content://media --method scan_volume --arg external_primary")
  // a phone in the light theme is the one that would draw dark icons on the sky
  sh("cmd uimode night no")
  sh("wm dismiss-keyguard")
  sh(`am start -W -n ${APP}/.MainActivity`)
  await connect()
  await until("window", `return !!document.querySelector(".first-folder")`)
  await sleep(4)
  // from the first picture on as a phone with a graphics chip draws it
  await page(`localStorage.setItem("aurora-software-scene", "1"); location.reload(); return true`)
  await sleep(12)
  log("first start", q(await clear()))
  await picture("01-first-start")
  const ground = bright(0.87, 0.95)
  check(`covers lie on the ground (brightness ${ground}; 6 without them)`, ground > 14)
  await tap(".first-folder", "", 3)
  if (await allowUntil(`return !!document.querySelector('[aria-label="Folders with music"] input:checked')`)) await tap("[role=dialog] button[type=submit]")
  await until("the songs", `const r = await fetch(window.__AURORA_BASE_URL__ + "/api/songs", { headers: { "X-Aurora-Token": window.__AURORA_TOKEN__ } }); return (await r.json()).data?.length >= 22`, 90)
  await sleep(8)
  const songs = (await call("/songs")) ?? []
  for (const [name, from, count] of [["Evening walk", 0, 8], ["Long drive", 5, 12], ["Sunday kitchen", 9, 6]]) {
    const list = await call("/playlists", { name })
    for (const s of songs.slice(from, from + count)) await call(`/playlists/${list?.id}/songs`, { song_id: s.id })
  }
  for (const [i, s] of songs.slice(0, 7).entries()) await call(`/songs/${s.id}/played`, { started_at: Math.floor(Date.now() / 1000) - i * 7 * 3600, listened_ms: 200000 })
  // the window reads again what was made beside it, and draws its scene as a phone with a graphics chip does
  await page(`location.reload(); return true`)
  await sleep(20)
  await listen()
  log("3D scene:", await page(`return !document.querySelector(".night-gl[data-flat]")`))
}

/** The song page lying down: the words stand under the cover, not on it. */
async function room(name) {
  // where the scene drew the song's own cover: in 3D it has no button on the page
  const gap = await page(`const A = window.__auroraAndroid, t = document.querySelector(".night-title h2")?.getBoundingClientRect()
    const cover = await new Promise((done) => { let off; off = A.stage.onFrame((f) => { const c = f.queue.find((q) => q.index === A.player.getState().queueIndex); if (c) { setTimeout(() => off()); done(c) } }); setTimeout(() => done(null), 5000) })
    return cover && t && cover.size > 40 ? Math.round(t.top - cover.y - cover.size / 2) : "no cover"`)
  check(`${name}: room between cover and title (${gap} px)`, typeof gap === "number" && gap >= 8)
}

async function upright() {
  await tap(".tab", "Mix", 4)
  await picture("02-mix")
  await tap("[data-filter]", "Genre")
  await picture("03-mix-filter")
  await back()
  await tap(".tab", "Library")
  await picture("04-library")
  await back()
  await library("All Songs")
  await picture("05-all-songs")
  await hold("Night on Bald Mountain")
  await picture("06-song-menu")
  // a finger, not a click: only a finger brings the keyboard
  const playlists = () => page(`return { open: !!document.querySelector(".app-menu-side"), keyboard: document.documentElement.hasAttribute("data-keyboard") }`)
  await finger('[role="menu"] [data-item="playlists"]')
  let now = await playlists()
  check(`the playlists come without a keyboard over them (${q(now)})`, now.open === true && now.keyboard === false)
  await picture("07-add-to-playlist")
  await finger(".app-menu-side input")
  await until("the page knows of the keyboard", `return document.documentElement.hasAttribute("data-keyboard")`, 10)
  await sleep(1)
  now = await playlists()
  check(`the playlists stay while the keyboard opens (${q(now)})`, now.open === true && now.keyboard === true)
  await picture("07b-search-a-playlist")
  // the keyboard, the playlists, the menu; one press more would leave the app
  for (let i = 0; i < 3 && (await page(`return !!document.querySelector(".app-menu")`)) === true; i++) {
    await back()
    log("after Back:", q(await playlists()))
  }
  check("Back closes the menu and stays in the app", (await until("the menu is closed", `return !document.querySelector(".app-menu") && document.visibilityState === "visible"`, 10)) === true)
  await hold("Night on Bald Mountain")
  const top = await page(`const r = document.querySelector(".app-menu-head")?.getBoundingClientRect(); return r && { x: Math.round((r.x + r.width / 2) * devicePixelRatio), y: Math.round((r.y + r.height / 2) * devicePixelRatio) }`)
  await told()
  // slowly: the emulator takes so long to say the finger is down that a short swipe ends without one move, as a tap
  if (top?.x) sh(`input swipe ${top.x} ${top.y} ${top.x} ${top.y + 900} 3000`)
  await sleep(2)
  await picture("07c-pulled-down")
  const pulled = await told()
  log("told:", pulled)
  check("a finger pulls the menu down and it closes", / move /.test(pulled) && !/click/.test(pulled) && (await page(`return !document.querySelector(".app-menu") && document.visibilityState === "visible"`)) === true)
  await hold("Night on Bald Mountain")
  // Android sends no click after a press as long as this
  await finger('[role="menu"] [data-item="playlists"]', 1200)
  check("a slow press opens the playlists too", (await playlists()).open === true)
  await back()
  await tap('[role="menu"] [role="menuitem"]', "Edit details")
  await picture("08-dialog")
  // Back puts the keyboard away first, on some versions of Android together with the dialog
  for (let i = 0; i < 3 && (await page(`return !!document.querySelector("[role=dialog]")`)) === true; i++) await back()
  check("Back closes the dialog", (await page(`return !document.querySelector("[role=dialog]")`)) === true)
  await library("Albums")
  await sleep(3)
  await picture("09-albums")
  await tap('[aria-label^="Open Night on Bald"]', "", 3)
  await picture("10-album")
  await back()
  await library("Evening walk")
  await picture("11-playlist")
  const fitting = await until("songs that go with the playlist", `const all = document.querySelectorAll(".goes-row"); all[0]?.closest("section").scrollIntoView({ block: "end" }); return all.length`, 20)
  check(`songs that go with the playlist stand under it (${fitting})`, fitting > 0)
  await picture("11b-goes-with")
  await page(`document.querySelector("[data-scroll-main]").scrollTop = 0; return true`)
  await library("Folders")
  await picture("12-folders")
  await library("History")
  await picture("13-history")
  await tap("button", "Looking back", 3)
  check("looking back says how long it was", (await page(`return /^You listened for \\d/.test(document.querySelector(".back-say")?.innerText ?? "")`)) === true)
  await picture("13b-looking-back")
  await back()
  check("Back goes from there to the history", !!(await until("the history", `return document.querySelector("h1")?.innerText === "History"`, 10)))
  await tap(".tab", "Settings", 3)
  await picture("14-settings")
  await tap(".tab", "Search", 2)
  await page(`const i = document.querySelector(".view-search input"); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(i, "night"); i.dispatchEvent(new Event("input", { bubbles: true })); i.blur(); return true`)
  await sleep(2)
  await picture("15-search")
  await page(`const i = document.querySelector(".view-search input"); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(i, "nihgt"); i.dispatchEvent(new Event("input", { bubbles: true })); return true`)
  await sleep(2)
  check("a typing mistake still finds songs", (await page(`return document.querySelector("[data-scroll-main] [role=status]")?.innerText.includes("come close") && document.querySelectorAll("tr.song-row").length > 0`)) === true)
  await picture("15b-search-near")
  await keyboard("16-search-keyboard")
  await tap(".tab", "Settings", 3)
  await tap("button", "Choose a folder", 4)
  await picture("14b-choose-a-folder")
  // the dialog puts the keyboard up: its own button closes both
  await tap("[role=dialog] button", "Cancel")
  await library("All Songs")
  await hold("Night on Bald Mountain")
  await tap('[role="menu"] [role="menuitem"]', "Play")
  await sleep(2)
  await tap('[aria-label="Open Now Playing"]', "", 4)
  await picture("17-song-page")
  await tap('.night-float button[aria-label*="yrics"]', "", 3)
  await picture("18-lyrics")
  await tap('.night-float button[aria-label*="yrics"]')
  await tap('[aria-label="Open queue"]', "", 3)
  await picture("19-queue")
  await back(2)
}

/** A phone without 3D graphics shows plain covers instead. */
async function plain() {
  await page(`localStorage.removeItem("aurora-software-scene"); location.reload(); return true`)
  await sleep(10)
  await library("All Songs")
  await hold("Night on Bald Mountain")
  await tap('[role="menu"] [role="menuitem"]', "Play")
  await sleep(2)
  await tap('[aria-label="Open Now Playing"]', "", 4)
  await tap('.night-float button[aria-label*="yrics"]', "", 3)
  await picture("27-plain-lyrics")
  await tap('.night-float button[aria-label*="yrics"]')
  sh("settings put system user_rotation 1")
  await sleep(6)
  await room("lying down without 3D")
  await picture("28-side-plain-song-page")
  sh("settings put system user_rotation 0")
  await sleep(5)
  await back()
}

async function sideways() {
  sh("settings put system accelerometer_rotation 0")
  sh("settings put system user_rotation 1")
  await sleep(5)
  log("sideways", q(await clear()))
  await tap(".tab", "Mix", 4)
  await picture("20-side-mix")
  await library("Albums")
  await sleep(2)
  await picture("21-side-albums")
  await library("Evening walk")
  await picture("22-side-playlist")
  await library("All Songs")
  await picture("23-side-all-songs")
  await tap(".tab", "Search", 2)
  await keyboard("24-side-keyboard")
  await library("All Songs")
  await tap('[aria-label="Open Now Playing"]', "", 4)
  await room("lying down")
  await picture("25-side-song-page")
  await tap('[aria-label="Open queue"]', "", 3)
  await picture("26-side-queue")
  await back(2)
  sh("settings put system user_rotation 0")
  await sleep(3)
}

/** The app that is handed out: it starts, and offers no debugger. */
async function handedOut() {
  socket.close()
  log("remove:", adb("uninstall", APP))
  const installed = adb("install", handout)
  log("install the handed-out app:", installed)
  if (!/Success/.test(installed)) return log("NOT TRIED: the emulator does not take the arm64 app")
  sh(`am start -W -n ${APP}/.MainActivity`)
  await sleep(40)
  await picture("30-handed-out")
  const pid = sh(`pidof ${APP}`)
  check("the handed-out app runs", /^\d+$/.test(pid))
  // a test system image opens every web view to the debugger, so the socket says nothing here; the package does
  check("the handed-out app is no debug build", !/DEBUGGABLE/.test(sh(`dumpsys package ${APP} | grep flags=`)))
}

try {
  await setUp()
  for (const part of [upright, sideways, plain, handedOut]) {
    try {
      await part()
    } catch (e) {
      failures++
      log("  FAIL part", part.name, e.stack)
      shot(`failed-${part.name}`)
    }
  }
  log("PICTURES, FAILED CHECKS:", failures)
  if (failures) process.exitCode = 1
} catch (e) {
  log("DRIVER FAILED:", e.stack)
  shot("failed")
  process.exitCode = 1
}
socket?.close()
process.exit(process.exitCode ?? 0)
