// phone.mjs <songs> <out> <apk>: what would still think it is a computer. A fresh install with songs in Music, in a
// folder of Download and on a card: the folders as the phone lists them, a moved folder, a playlist file, the words on
// screen, what comes from the internet, no backup, and a tablet.
import { execFileSync } from "node:child_process"
import { writeFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { APP, adb, allowUntil, click, connect, into, key, log, page, sh, shot, sleep, socket, tapSystem, until } from "./lib.mjs"

const [songsDir, dir, apk] = process.argv.slice(2)
into(dir)
let failures = 0
function check(what, good) {
  if (!good) failures++
  log(good ? "  ok  " : "  FAIL", what)
}
const q = JSON.stringify
const call = (path) =>
  page(`const r = await fetch(window.__AURORA_BASE_URL__ + "/api${path}", { headers: { "X-Aurora-Token": window.__AURORA_TOKEN__ } }); return (await r.json()).data`)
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
const library = async (entry) => {
  await tap(".tab", "Library", 1.5)
  await tap(".night-drawer button", entry, 3)
}
const rows = () =>
  page(`return [...document.querySelectorAll('[aria-label="Folders with music"] li label')].map((l) => { const [name, songs] = [...l.querySelectorAll("span")].map((s) => s.textContent); return (l.querySelector("input").checked ? "[x] " : "[ ] ") + name + ", " + songs })`)
const tick = (name) =>
  page(`const l = [...document.querySelectorAll('[aria-label="Folders with music"] li label')].find((l) => l.querySelector("span").textContent === ${q(name)}); l?.querySelector("input").click(); return !!l`)

// what only a computer has, as words on screen; a path is one as well
const FOREIGN = /computer|keyboard|\bdrop\b|\bmouse\b|\bctrl\b|right.click|\bbrowse\b|\/storage\/|\/home\//i
async function words(where) {
  const text = await page(`return [document.body.innerText, ...[...document.querySelectorAll("input[placeholder]")].map((i) => i.placeholder)].join("\\n")`)
  const found = String(text).split("\n").filter((l) => FOREIGN.test(l))
  check(`${where}: nothing of a computer on screen ${found.length ? q(found) : `(${String(text).length} characters read)`}`, !found.length && String(text).length > 20)
}

/** A node of what the system shows, by its text or description. */
function system(label) {
  sh("uiautomator dump /sdcard/ui.xml")
  const xml = sh("cat /sdcard/ui.xml")
  const node = xml.split("<node").find((n) => n.includes(`text="${label}"`) || n.includes(`content-desc="${label}"`))
  const b = node?.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/)
  if (!b) return false
  sh(`input tap ${(+b[1] + +b[3]) >> 1} ${(+b[2] + +b[4]) >> 1}`)
  return true
}

let card
const scanAll = () => {
  sh("content call --uri content://media --method scan_volume --arg external_primary")
  if (card) sh(`content call --uri content://media --method scan_volume --arg ${card.toLowerCase()}`)
}

async function setUp() {
  log("clear:", sh(`pm clear ${APP}`))
  sh("rm -rf /sdcard/Music /sdcard/Download /sdcard/Tunes; mkdir -p /sdcard/Music /sdcard/Download/Telegram /sdcard/Ringtones")
  for (let i = 0; i < 30 && !card; i++) {
    card = sh("sm list-volumes public").match(/mounted\s+(\S+)/)?.[1]
    if (!card) await sleep(2)
  }
  check(`a card is in the phone (${card})`, !!card)
  const put = (file, to) => log("push:", adb("push", `${songsDir}/${file}`, to))
  put("01 - Tone 1.flac", "/sdcard/Music/")
  put("02 - Tone 2.flac", "/sdcard/Music/")
  put("02 - Tone 2.lrc", "/sdcard/Music/")
  put("03 - Tone 3.flac", "/sdcard/Download/Telegram/")
  put("04 - Tone 4.mp3", "/sdcard/Download/Telegram/")
  // a ringtone is no music
  put("04 - Tone 4.mp3", "/sdcard/Ringtones/ring.mp3")
  if (card) {
    sh(`mkdir -p /storage/${card}/Songs`)
    put("05 - Tone 5.m4a", `/storage/${card}/Songs/`)
  }
  scanAll()
  await sleep(5)
  sh(`am start -W -n ${APP}/.MainActivity`)
  await connect()
  await until("window", `return !!document.querySelector(".first-folder")`)
  await sleep(4)
}

async function choosing() {
  await words("first start")
  await picture("40-first-start")
  check("no “Add one song” on the first screen", !(await page(`return document.body.innerText.includes("Add one song")`)))
  await tap(".first-folder")
  check("the folders are there", await allowUntil(`return document.querySelectorAll('[aria-label="Folders with music"] li').length > 0`))
  const first = await rows()
  log("folders:", q(first))
  check("top folders first, Music ticked and nothing else", q(first) === q([
    "[ ] Download, 2 songs", "[x] Music, 2 songs", "[ ] SD card/Songs, 1 song", "[ ] Download/Telegram, 2 songs",
  ]))
  check("no path to type and nothing to browse", !(await page(`return !!document.querySelector("#scan-path")`)))
  await words("choosing folders")
  await picture("41-choose-folders")
  await tick("Download")
  await tick("SD card/Songs")
  await sleep(3)
  const ticked = await rows()
  log("ticked:", q(ticked))
  check("a folder inside a ticked one is not offered again", ticked.length === 3 && !ticked.join().includes("Telegram"))
  await picture("42-folders-ticked")
  await tap("[role=dialog] button[type=submit]", "", 2)
  await until("five songs", `const r = await fetch(window.__AURORA_BASE_URL__ + "/api/songs", { headers: { "X-Aurora-Token": window.__AURORA_TOKEN__ } }); return (await r.json()).data?.length === 5`, 60)
  await sleep(6)
  await streams("read from Music, Download and the card")
  const songs = (await call("/songs")) ?? []
  const two = songs.find((s) => s.title === "Tone 2")
  log("words beside Tone 2 (a file that is no music):", q(await call(`/songs/${two?.id}/lyrics`))?.slice(0, 120))
  const watched = ((await call("/watch")) ?? []).map((w) => w.folder_path).sort()
  log("watched:", q(watched))
  check("all three folders are watched", watched.length === 3)
  const lists = ((await call("/playlists")) ?? []).map((p) => p.name).sort()
  check(`a playlist for each folder with songs: ${q(lists)}`, q(lists) === q(["Music", "Songs", "Telegram"]))
}

async function streams(what, holds = "/05") {
  const got = await page(`const at = window.__AURORA_BASE_URL__ + "/api", h = { "X-Aurora-Token": window.__AURORA_TOKEN__ }
    const songs = (await (await fetch(at + "/songs", { headers: h })).json()).data
    return Promise.all(songs.map(async (s) => { const r = await fetch(at + "/songs/" + s.id + "/stream", { headers: { ...h, Range: "bytes=0-999" } }); return [s.title, r.status, (await r.arrayBuffer()).byteLength, s.file_path] }))`)
  log(what, q(got))
  check(`${what}: the server reads all ${got?.length} files`, got?.length === 5 && got.every(([, status, size]) => status === 206 && size === 1000) && got.some(([, , , path]) => path.includes(holds)))
}

async function settings() {
  await tap(".tab", "Settings", 3)
  for (const group of ["Music folders", "Playback", "Look and motion", "Connections", "App"]) {
    await tap(".set-groups button", group, 2)
    if (await click(".set-more")) await sleep(1)
    await words(`Settings, ${group}`)
    const names = await page(`return document.querySelector(".set-column").innerText`)
    if (group === "Music folders") {
      check("folders are named as a phone names them", /Music/.test(names) && !/\/storage\//.test(names))
      check("no “Add one song”, a playlist file yes", !/Add one song/.test(names) && /Bring in a playlist/.test(names))
      await picture("43-settings-folders")
    }
    if (group === "Connections") check("no assistant", !/assistant/i.test(names))
    if (group === "App") {
      check("no updates, keys or folders to open", !/Look for updates|Keyboard shortcuts|Data folder|Log file/.test(names))
      await picture("44-settings-app")
    }
  }
  await tap(".set-groups button", "Music folders", 2)
  await tap("button", "Choose a folder", 4)
  check(`“Add a folder” lists the folders: ${q(await rows())}`, (await rows())?.length === 4)
  await picture("45-add-a-folder")
  await tap("[role=dialog] button", "Cancel")
}

async function moved() {
  // Android lets no one rename its own folders (Music, Download): the one on the card
  log("── a folder is renamed")
  log("renamed:", sh(`mv /storage/${card}/Songs /storage/${card}/Tunes; ls /storage/${card}`))
  scanAll()
  await tap(".tab", "Mix", 2)
  await tap(".tab", "Settings", 5)
  await tap(".set-groups button", "Music folders", 3)
  await until("the folder is missed", `return document.querySelector(".set-column").innerText.includes("Not found")`, 20)
  await tap("button", "Choose again", 4)
  await words("choosing again")
  await picture("46-folder-moved")
  check("the new place is offered", await click('[aria-label="Where the folder is now"] button', "SD card/Tunes"))
  await sleep(10)
  await streams("after the folder moved", "/Tunes/05")
}

/** In the system's file box, which stands open. */
async function takeFile(name) {
  let taken = system(name)
  if (!taken && system("Show roots")) {
    await sleep(2)
    system("Downloads")
    await sleep(3)
    taken = system(name)
  }
  if (!taken) log("the file box shows:", sh("cat /sdcard/ui.xml").match(/text="[^"]+"/g)?.join(" ").slice(0, 600))
  check(`${name} is there to be taken`, taken)
}

async function youTube() {
  log("── YouTube, through a file in place of yt-dlp")
  execFileSync("python3", ["-m", "zipapp", fileURLToPath(new URL("stand-in", import.meta.url)), "-p", "/usr/bin/env python3", "-o", `${dir}/yt-dlp`])
  log("push:", adb("push", `${dir}/yt-dlp`, "/sdcard/Download/yt-dlp"))
  scanAll()
  await tap(".tab", "Settings", 3)
  await tap(".set-groups button", "Connections", 2)
  await page(`document.querySelector("[data-yt-dlp-file]")?.closest(".set-row, section, div").scrollIntoView({ block: "center" }); return true`)
  check("it is off, and wants a file", await page(`return document.querySelector('[role=switch][aria-label="Play from YouTube"]')?.disabled === true`))
  await picture("60-youtube-file")
  // without a network: the browser is to open, not to fetch the real one
  sh("svc wifi disable; svc data disable")
  await tap("a", "Download yt-dlp", 4)
  const inFront = /(?:top|m)ResumedActivity[^\n]* ([\w.]+)\//.exec(sh("dumpsys activity activities"))?.[1]
  check(`the download goes to the browser (${inFront})`, !!inFront && inFront !== APP)
  if (inFront && inFront !== APP) sh(`am force-stop ${inFront}`)
  sh(`svc wifi enable; svc data enable; am start -W -n ${APP}/.MainActivity`)
  await sleep(2)
  await tap("button", "Choose the yt-dlp file", 5)
  const began = Date.now()
  await takeFile("yt-dlp")
  const ready = await until("yt-dlp is taken", `return document.body.innerText.includes("version 1.2.3")`, 120)
  log(`ready ${((Date.now() - began) / 1000).toFixed(1)} s after it was chosen`)
  check("the first file switches it on", !!ready && (await page(`return document.querySelector('[role=switch][aria-label="Play from YouTube"]')?.getAttribute("aria-checked")`)) === "true")
  await words("YouTube in Settings")
  await page(`document.querySelector("[data-yt-dlp-file]")?.parentElement.scrollIntoView({ block: "center" }); return true`)
  await picture("61-youtube-on")
  // one by one: a slow emulator needs long for three. The first goes to two sites and back, which may take half a minute
  await page(`window.__found = []; void (async () => { for (const word of ["is all well", "two", "three"]) { const from = performance.now()
    const r = await (await fetch(window.__AURORA_BASE_URL__ + "/api/addons/aurora.youtube/search?q=" + encodeURIComponent(word), { headers: { "X-Aurora-Token": window.__AURORA_TOKEN__ } })).json()
    window.__found.push({ title: r.data?.tracks?.[0]?.title ?? JSON.stringify(r).slice(0, 200), ms: Math.round(performance.now() - from) }) } })(); return true`)
  await until("three searches are answered", `return window.__found.length === 3`, 60)
  const found = await page(`return window.__found`)
  log("three searches:", q(found))
  check(`Python has what yt-dlp needs (${found[0]?.title ?? found[0]})`, found.length === 3 && found.every((f) => f.title === "All well"))
  const heard = (await call("/songs"))?.find((s) => s.title === "Tone 1")
  await page(`await fetch(window.__AURORA_BASE_URL__ + "/api/songs/${heard?.id}/played", { method: "POST", headers: { "X-Aurora-Token": window.__AURORA_TOKEN__, "Content-Type": "application/json" }, body: JSON.stringify({ started_at: Math.floor(Date.now() / 1000) - 600, listened_ms: 200000 }) }); return true`)
  await library("YouTube")
  await tap("[data-scroll-main] .nothing button", "Find some", 1)
  check("songs like the one that was played", !!(await until("songs like it", `return document.querySelector("[data-scroll-main]").innerText.includes("Because you play Tone 1")`, 30)))
  await picture("61b-youtube-new-to-you")
  await page(`const i = document.querySelector(".view-search input"); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(i, "tone"); i.dispatchEvent(new Event("input", { bubbles: true }))`)
  await until("a song is found", `return document.querySelector("[data-scroll-main]")?.innerText.includes("All well")`, 20)
  await picture("62-youtube-found")
  // it lasts a second: over and over, or a song of the library would be what sounds
  await page(`window.__auroraAndroid.player.setState({ repeatMode: "one" }); return true`)
  await click("[data-scroll-main] .shelf-line", "All well")
  const plays = await until("it sounds", `const s = await window.__TAURI_INTERNALS__.invoke("plugin:aurora-mobile|player_state"), song = window.__auroraAndroid.player.getState().currentSong
    return s.playing && s.positionMs > 100 && song.title === "All well" && s.key === song.id + "#0"`, 20)
  check("a song from there sounds in Android's own player", !!plays)
  await until("a similar song comes", `return window.__auroraAndroid.player.getState().queue.length > 1`, 20)
  const queue = await page(`return window.__auroraAndroid.player.getState().queue.map((s) => s.title)`)
  check(`a similar song follows it (${q(queue)})`, q(queue) === q(["All well", "Another tone"]))
  await picture("63-youtube-plays")
  await click("[data-scroll-main] .shelf-line button[aria-label^='Add']")
  const over = await until("a message", `const m = document.querySelector("[data-sonner-toast][data-mounted=true]")?.getBoundingClientRect(), bar = document.querySelector(".night-dock").getBoundingClientRect(); return m && { bottom: m.bottom, bar: bar.top }`, 10)
  await picture("64-message")
  check(`a message stands above the bar (${q(over)})`, !!over && over.bottom <= over.bar)
  await page(`window.__auroraAndroid.player.getState().stop(); window.__auroraAndroid.player.setState({ repeatMode: "none" }); return true`)
}

async function playlist() {
  log("── a playlist from a file")
  const list = { playlist: { name: "From a file" }, songs: [{ title: "Tone 1", artist: "Test Tones" }, { title: "Tone 5", artist: "Test Tones" }] }
  writeFileSync(`${dir}/mix.json`, JSON.stringify(list))
  log("push:", adb("push", `${dir}/mix.json`, "/sdcard/Download/mix.json"))
  scanAll()
  await sleep(3)
  await tap("button[aria-label], .set-column button", "Choose a file", 5)
  await picture("47-file-box")
  await takeFile("mix.json")
  await sleep(6)
  const made = ((await call("/playlists")) ?? []).find((p) => p.name === "From a file")
  check(`the playlist is there, with 2 songs (${made?.song_count})`, made?.song_count === 2)
  await picture("48-playlist-brought-in")
  await library("From a file")
  await words("a playlist")
  await tap('[aria-label="Export playlist"]', "", 2)
  await tap('[data-slot="popover-close"]', "M3U8", 5)
  await saveHere("the playlist", "From a file.m3u8", (text) => text.startsWith("#EXTM3U") && text.includes("Tone 5"))
  await library("Folders")
  await words("Folders")
  await picture("49-folders")
}

/** Android's box asks where the file goes: its own place is taken, and the file read there. */
async function saveHere(what, name, good) {
  shot(`65-save-${name.split(".").at(-1)}`)
  const pressed = system("SAVE") || system("Save") || (await tapSystem(["button1"]))
  if (!pressed) log("the box shows:", sh("cat /sdcard/ui.xml").match(/text="[^"]+"/g)?.join(" ").slice(0, 600))
  await sleep(4)
  const text = sh(`cat '/sdcard/Download/${name}'`)
  check(`${what} is saved as ${name} (${text.length} characters)`, pressed && good(text))
}

async function libraryFile() {
  log("── the library as a file")
  await tap(".tab", "Settings", 3)
  await tap(".set-groups button", "Music folders", 3)
  const press = (row) => page(`const r = [...document.querySelectorAll(".set-text")].find((e) => e.innerText.includes(${q(row)}))?.parentElement; r?.scrollIntoView({ block: "center" }); const b = r?.querySelector(".set-side button"); b?.click(); return !!b`)
  const day = await page(`const d = new Date(), two = (n) => String(n).padStart(2, "0"); return d.getFullYear() + "-" + two(d.getMonth() + 1) + "-" + two(d.getDate())`)
  check("the phone offers to save it", (await press("Save your library to a file")) === true)
  await sleep(5)
  const name = `Aurora library ${day}.json`
  await saveHere("the library", name, (text) => JSON.parse(text).playlists?.some((p) => p.name === "From a file"))
  check("and to bring it in", (await press("Bring in a library from a file")) === true)
  await sleep(5)
  await takeFile(name)
  const says = await until("the look at it", `return document.querySelector("[role=dialog], [role=alertdialog]")?.innerText`, 20)
  log("it says:", q(says))
  check("its own file holds nothing new", /nothing|already/i.test(says ?? ""))
  await picture("66-library-file")
  await tap("[role=dialog] button", "Done")
}

/** What the server inside the app says to an add-on at this address. */
const asks = (address) =>
  page(`const r = await fetch(window.__AURORA_BASE_URL__ + "/api/addons", { method: "POST", headers: { "Content-Type": "application/json", "X-Aurora-Token": window.__AURORA_TOKEN__ }, body: ${q(q({ base_url: address }))} }); return (await r.json()).detail`)

async function online() {
  log("── the internet")
  // a page that has no add-on: that it says so shows that the secure connection stands
  const [good, wrong] = [await asks("https://example.com"), await asks("https://wrong.host.badssl.com")]
  check(`a secure connection stands (${good})`, /returned \d+/.test(good))
  check(`one with another's certificate does not (${wrong})`, /unreachable/.test(wrong))
}

function backup() {
  log("── Google's backup")
  const flags = sh(`dumpsys package ${APP} | grep -E "^ *(pkgFlags|flags)="`)
  log(flags.replace(/\n/g, " "))
  check("the package allows no backup", /HAS_CODE/.test(flags) && !/ALLOW_BACKUP/.test(flags))
  sh("bmgr enable true")
  const asked = sh(`bmgr backupnow ${APP}`)
  log(asked.replace(/\n/g, " | "))
  check("Android's backup refuses the app", /Backup is not allowed/i.test(asked))
}

const state = () =>
  page(`return { width: innerWidth, height: innerHeight, screen: screen.height, phone: document.documentElement.dataset.phone ?? null, side: !!document.querySelector(".night-sidebar")?.offsetParent }`)
/** The page's own view, as the system sees it: below the status bar and above the bar at the bottom. */
function clearOfBars(what) {
  sh("uiautomator dump /sdcard/ui.xml")
  const view = sh("cat /sdcard/ui.xml").split("<node").find((n) => n.includes('class="android.webkit.WebView"'))?.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/)
  const frames = sh("dumpsys window")
  const bar = (type) => frames.match(new RegExp(`type=${type} frame=\\[(\\d+),(\\d+)\\]\\[(\\d+),(\\d+)\\] visible=true`))
  const top = bar("statusBars")
  const bottom = bar("navigationBars")
  log(`${what}: page ${view?.slice(1).join(",")} status ${top?.slice(1).join(",")} navigation ${bottom?.slice(1).join(",")}`)
  check(`${what}: the page is clear of the system's bars`, !!view && !!top && +view[2] >= +top[4] && (!bottom || +view[4] <= +bottom[2]))
  return view && { left: +view[1], top: +view[2] }
}

async function tablet() {
  log("── a tablet")
  socket.close()
  sh(`am force-stop ${APP}`)
  sh("wm size 2048x2732")
  sh("wm density 320")
  await sleep(5)
  sh(`am start -W -n ${APP}/.MainActivity`)
  await connect()
  await until("tablet window", `return !!document.querySelector(".night-main")`)
  await sleep(10)
  let view
  for (const [rotation, name] of [[0, "upright"], [1, "side"]]) {
    sh("settings put system accelerometer_rotation 0")
    sh(`settings put system user_rotation ${rotation}`)
    await sleep(8)
    const now = await state()
    log(name, q(now))
    check(`tablet ${name}: the computer's layout`, now.phone === null && now.side && now.width >= 960)
    view = clearOfBars(`tablet ${name}`)
    await tap(".night-sidebar button", "All Songs", 4)
    await picture(`50-tablet-${name}-songs`)
    await tap(".night-sidebar button", "Settings", 3)
    await words(`tablet ${name}, Settings`)
    await picture(`51-tablet-${name}-settings`)
  }
  await tap(".night-sidebar button", "All Songs", 4)
  const at = await page(`const r = document.querySelector(".view-search input")?.getBoundingClientRect(); return r && { x: (r.x + r.width / 2) * devicePixelRatio, y: (r.y + r.height / 2) * devicePixelRatio }`)
  if (at?.x && view) sh(`input tap ${Math.round(at.x + view.left)} ${Math.round(at.y + view.top)}`)
  await sleep(5)
  const open = await state()
  log("keyboard", q(open), /mInputShown=true/.test(sh("dumpsys input_method")))
  check("tablet: the keyboard does not turn it into a phone", /mInputShown=true/.test(sh("dumpsys input_method")) && open.phone === null && open.side)
  await picture("52-tablet-side-keyboard")
  key("KEYCODE_BACK")
  await sleep(2)
  sh("settings put system user_rotation 0")
  sh("wm size reset")
  sh("wm density reset")
}

try {
  log("install:", adb("uninstall", APP), adb("install", apk))
  await setUp()
  for (const part of [choosing, settings, moved, playlist, libraryFile, youTube, online, backup, tablet]) {
    try {
      await part()
    } catch (e) {
      failures++
      log("  FAIL part", part.name, e.stack)
      shot(`failed-${part.name}`)
    }
  }
  log("PHONE, FAILED CHECKS:", failures)
  if (failures) process.exitCode = 1
} catch (e) {
  log("DRIVER FAILED:", e.stack)
  shot("failed")
  process.exitCode = 1
}
socket?.close()
process.exit(process.exitCode ?? 0)
