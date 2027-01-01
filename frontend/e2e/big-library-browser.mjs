// The same library in a real browser, with the old and the new window and server in turns.
// Usage: node e2e/big-library-browser.mjs --old <server> --new <server> --oldDist <dir> --newDist <dir>
//   --data <dir> --out <dir> [--reps 15]
import { spawn } from "node:child_process"
import { chromium } from "playwright"
import { API, args, libraries, report, sleep, startServer } from "./big-library-common.mjs"

const APP = "http://localhost:5181"
const opts = args({ oldDist: {}, newDist: {} })
const REPS = Number(opts.reps ?? 15)
const sides = { old: { server: opts.old, dist: opts.oldDist }, new: { server: opts.new, dist: opts.newDist } }
const LIMIT = 90_000

const rows = new Map()
function note(side, name, value) {
  if (!rows.has(name)) rows.set(name, { name, old: [], new: [] })
  rows.get(name)[side].push(value)
}

/** The window as built, on the port the server lets in. */
async function serve(dist) {
  const child = spawn("node", ["node_modules/vite/bin/vite.js", "preview", "--outDir", dist, "--port", "5181", "--strictPort"], { stdio: "ignore" })
  for (let i = 0; i < 300; i++) {
    try {
      if ((await fetch(APP)).ok) return () => new Promise((done) => (child.once("exit", done), child.kill()))
    } catch {
      await sleep(100)
    }
  }
  throw new Error("the window was not served")
}

/** Notes every stretch of 50 ms and more in which the main thread did nothing else. */
function watchLongTasks() {
  window.__long = []
  new PerformanceObserver((list) => {
    for (const e of list.getEntries()) window.__long.push({ at: e.startTime, ms: e.duration })
  }).observe({ type: "longtask", buffered: true })
}

/** Longest blocked stretch and all of them added up, since `from` (page time). */
const blocked = (page, from) =>
  page.evaluate((from) => {
    const since = window.__long.filter((t) => t.at + t.ms > from)
    return { longest: Math.max(0, ...since.map((t) => t.ms)), total: since.reduce((n, t) => n + t.ms, 0) }
  }, from)

const clock = (page) => page.evaluate(() => performance.now())
const row = (page) => page.locator(".night-main tbody tr.song-row").first()
/** Aurora starts in Mix, and Mix is there when it says how many songs it has. */
const mix = (page) => page.locator(".mix-count")
const nav = (page, name) => page.locator(".night-sidebar").getByRole("button", { name, exact: true })

/** Does `act`, waits for `seen`, and notes how long both took and how long the page was blocked. */
async function timed(page, side, name, act, seen) {
  const from = await clock(page)
  await act()
  await seen()
  note(side, name, (await clock(page)) - from)
  // the observer is told after the task
  await sleep(100)
  note(side, `${name}: blocked, longest`, (await blocked(page, from)).longest)
}

/** Resolves when no request for `part` has been answered for 3 s. */
function quiet(page, part) {
  let last = Date.now()
  const seen = (res) => res.url().includes(part) && (last = Date.now())
  page.on("response", seen)
  return async () => {
    const end = Date.now() + LIMIT
    while (Date.now() - last < 3000 && Date.now() < end) await sleep(200)
    page.off("response", seen)
  }
}

async function playAll(page, side, name, button) {
  const main = page.locator("[data-scroll-main]")
  const stream = page.waitForRequest((r) => r.url().includes("/stream"), { timeout: LIMIT })
  // when the click fails, its error is the one to tell of
  stream.catch(() => {})
  const queued = quiet(page, "/songs/by-ids")
  const from = await clock(page)
  await main.getByRole("button", { name: button, exact: true }).click()
  await stream
  note(side, `${name}: until sound may start`, (await clock(page)) - from)
  await queued()
  const { longest, total } = await blocked(page, from)
  note(side, `${name}: blocked, longest`, longest)
  note(side, `${name}: blocked, in all`, total)
}

async function visit(page, side) {
  await page.goto(APP)
  await mix(page).waitFor({ timeout: LIMIT })
  note(side, "First picture after start", await clock(page))
  await sleep(100)
  note(side, "First picture after start: blocked, longest", (await blocked(page, 0)).longest)
  await sleep(1500)

  await timed(page, side, "Open All Songs", () => nav(page, "All Songs").click(), () => row(page).waitFor({ timeout: LIMIT }))
  await sleep(1000)
  await timed(page, side, "Open Albums", () => nav(page, "Albums").click(), () =>
    page.locator(".mix-head .shelf-title p").waitFor({ timeout: LIMIT }))
  // the first rows, and then the whole list: the new window asks for a few songs before all of them
  const whole = page.waitForResponse((r) => r.url().includes("/folders/songs") && !r.url().includes("limit=200"), { timeout: LIMIT })
    .then((r) => r.finished())
  whole.catch(() => {})
  const opening = await clock(page)
  await timed(page, side, "Open Folders", () => nav(page, "Folders").click(), () => row(page).waitFor({ timeout: LIMIT }))
  await whole
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => setTimeout(done))))
  note(side, "Open Folders: whole list", (await clock(page)) - opening)
  await sleep(1000)
  note(side, "Open Folders: whole list, blocked, longest", (await blocked(page, opening)).longest)
  await timed(page, side, "Back to Mix", () => nav(page, "Mix").click(), () => mix(page).waitFor({ timeout: LIMIT }))
  await timed(page, side, "Back to All Songs", () => nav(page, "All Songs").click(), () => row(page).waitFor({ timeout: LIMIT }))
  await sleep(500)

  const main = page.locator("[data-scroll-main]")
  for (let i = 0; i < 3; i++) {
    const height = await main.evaluate((el) => el.scrollHeight)
    await timed(page, side, "Jump to the end of the list", () => main.evaluate((el) => (el.scrollTop = el.scrollHeight)), () =>
      page.waitForFunction((was) => document.querySelector("[data-scroll-main]").scrollHeight > was, height, { timeout: LIMIT }))
  }
  await main.evaluate((el) => (el.scrollTop = 0))

  const search = page.locator(".view-search input")
  await search.pressSequentially("lanter", { delay: 120 })
  const found = page.waitForResponse((r) => r.url().includes("search=lantern"), { timeout: LIMIT })
  await timed(page, side, "Search as you type: last key to result", () => search.press("n"), async () => {
    await found
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => setTimeout(done))))
  })
  const cleared = page.waitForResponse((r) => r.url().includes("/api/songs?") && !r.url().includes("search"), { timeout: LIMIT })
  await search.fill("")
  await cleared
  await row(page).waitFor()

  await playAll(page, side, "Play All", "Play")

  for (let i = 0; i < 3; i++) {
    // the words of a song stand in an element of its own: a new one is the next song, whatever its title
    await page.locator(".night-who .night-tx").evaluate((el) => (el.dataset.seen = "1"))
    await timed(page, side, "Skip", () => page.getByRole("button", { name: "Next", exact: true }).click(), () =>
      page.locator(".night-who .night-tx:not([data-seen])").waitFor({ timeout: LIMIT }))
    await sleep(300)
  }

  await timed(page, side, "Open the queue", () => page.getByRole("button", { name: "Open queue" }).click(), () =>
    page.locator("[data-side-panel] [aria-label^='Remove ']").first().waitFor({ state: "attached", timeout: LIMIT }))
  await page.keyboard.press("Escape")
  await sleep(500)

  // eleven seconds of playing: what is kept every five seconds
  const playing = await clock(page)
  await sleep(11_000)
  note(side, "Playing: blocked, longest", (await blocked(page, playing)).longest)

  await playAll(page, side, "Shuffle All", "Shuffle all songs")

  const cdp = await page.context().newCDPSession(page)
  await cdp.send("HeapProfiler.collectGarbage")
  await cdp.send("Performance.enable")
  const { metrics } = await cdp.send("Performance.getMetrics")
  note(side, "Page memory with everything queued (MB)", metrics.find((m) => m.name === "JSHeapUsedSize").value / 1024 / 1024)

  // the queue comes back after a restart
  const restored = quiet(page, "/songs/by-ids")
  await page.reload()
  await mix(page).waitFor({ timeout: LIMIT })
  await restored()
  const again = await blocked(page, 0)
  note(side, "Start with the whole queue kept: blocked, longest", again.longest)
  note(side, "Start with the whole queue kept: blocked, in all", again.total)
}

const browser = await chromium.launch({ args: ["--mute-audio", "--autoplay-policy=no-user-gesture-required"] })
const errors = { old: [], new: [] }
const library = libraries(opts.data)
for (let rep = 0; rep < REPS; rep++) {
  for (const side of rep % 2 ? ["new", "old"] : ["old", "new"]) {
    const server = await startServer(sides[side].server, opts.data, library[side])
    const stop = await serve(sides[side].dist)
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } })
    const page = await context.newPage()
    await page.addInitScript((api) => {
      window.__AURORA_BASE_URL__ = api
      localStorage.setItem("aurora-welcome-dismissed", "1")
    }, API)
    await page.addInitScript(watchLongTasks)
    page.on("pageerror", (e) => errors[side].push(e.message))
    try {
      await visit(page, side)
    } catch (e) {
      // with what Playwright waited for, which names what stood in the way
      errors[side].push(`rep ${rep}: ${e.message.slice(0, 900)}`)
      console.error(side, e.message)
      await page.screenshot({ path: `${opts.out}/failed-${side}-${rep}.png` }).catch(() => {})
    }
    note(side, "Server memory, peak (MB)", server.memory().peak)
    await context.close()
    await stop()
    await server.stop()
    console.log(`rep ${rep}: ${side} done`)
  }
  // written as it goes: a run that runs out of time still says something
  const broken = errors.old.length && errors.new.length && rep === 0
  report(opts.out, "browser", `Browser, ${rep + 1} of ${REPS} rounds (ms)`, [...rows.values()], { errors }, rep + 1 === REPS || broken)
  // what neither side gets through is the script's fault: do not repeat it for an hour
  if (broken) break
}
await browser.close()
console.log(JSON.stringify(errors, null, 1))
if (errors.new.length) process.exitCode = 1
