// Browser harness for playback checks. It starts nothing itself: it expects a
// sidecar on AURORA_E2E_API and the dev frontend on AURORA_E2E_APP (see docs/development.md).
import { chromium } from "playwright"

export const API = process.env.AURORA_E2E_API ?? "http://127.0.0.1:8011"
export const APP = process.env.AURORA_E2E_APP ?? "http://localhost:5173"
export const TOKEN = process.env.AURORA_E2E_TOKEN ?? ""
export const AUDIO_DIR = process.env.AURORA_E2E_AUDIO ?? ""

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

export async function apiCall(method, path, body) {
  return api(method, path, body)
}

async function api(method, path, body) {
  const headers = { "Content-Type": "application/json" }
  if (TOKEN) headers["X-Aurora-Token"] = TOKEN
  const res = await fetch(`${API}/api${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  if (!res.ok) throw new Error(`${method} ${path} → ${res.status}: ${await res.text()}`)
  return res.json()
}

/** Notes the servers that are there, and gives back what removes only those added since. */
export async function keepServers() {
  const before = new Set((await api("GET", "/servers")).data.map((s) => s.id))
  return async () => {
    for (const s of (await api("GET", "/servers")).data) {
      if (!before.has(s.id)) await api("DELETE", `/servers/${s.id}?confirm=true`)
    }
  }
}

/** Scan AUDIO_DIR into the sidecar's library (idempotent). */
export async function scanAudio() {
  if (!AUDIO_DIR) throw new Error("AURORA_E2E_AUDIO is not set")
  await api("POST", "/scan", { folder_path: AUDIO_DIR })
}

/** All library songs, keyed by file name. */
export async function songsByFile() {
  const res = await api("GET", "/songs?limit=1000")
  const map = new Map()
  for (const s of res.data) if (s.file_path) map.set(s.file_path.split(/[\\/]/).pop(), s)
  return map
}

/** With `gpu`, the machine's graphics card draws: without one there is no 3D scene, and no page shows its covers.
 *  With `slow`, the processor draws the scene, a few frames a second, on every machine; scrollbars take room as on Windows.
 *  With `phone`, a touched screen held upright. */
export async function openApp({ gpu = false, slow = false, phone = false } = {}) {
  const browser = await chromium.launch({
    headless: true,
    ignoreDefaultArgs: slow ? ["--hide-scrollbars"] : [],
    args: [
      "--mute-audio",
      "--autoplay-policy=no-user-gesture-required",
      ...(gpu ? ["--use-gl=angle", "--use-angle=gl-egl", "--ignore-gpu-blocklist", "--enable-gpu"] : []),
      ...(slow ? ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] : []),
    ],
  })
  const page = await browser.newPage(phone ? { viewport: { width: 412, height: 915 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true } : {})
  // the scene leaves a processor to draw plain covers: here it is not told
  if (slow) await page.addInitScript(() => {
    const { getParameter } = WebGL2RenderingContext.prototype
    WebGL2RenderingContext.prototype.getParameter = function (name) {
      return name === 0x1f01 || name === 0x9246 ? "a graphics card" : getParameter.call(this, name)
    }
  })
  await page.addInitScript(
    ({ api, token }) => {
      window.__AURORA_BASE_URL__ = api
      if (token) window.__AURORA_TOKEN__ = token
      try {
        localStorage.setItem("aurora-welcome-dismissed", "1")
      } catch { /* storage unavailable */ }
    },
    { api: API, token: TOKEN },
  )
  const plays = []
  page.on("request", (req) => {
    const m = req.url().match(/\/api\/songs\/(\d+)\/played/)
    if (m && req.method() === "POST") {
      plays.push({ songId: Number(m[1]), body: req.postData(), at: Date.now() })
    }
  })
  page.on("pageerror", (err) => console.error("[page error]", err.message))
  await page.goto(APP)
  await page.waitForFunction(() => window.__auroraTest !== undefined, null, { timeout: 30_000 })
  return { browser, page, plays }
}

/** crossfadeSec 0 disables crossfade; otherwise enables it at that length. */
/** `goesOn`: "Keep playing", with which other songs follow the last one. */
export async function setCrossfade(page, crossfadeSec, curve = "linear", goesOn = false) {
  await page.evaluate(
    ({ sec, curve, goesOn }) => {
      const s = window.__auroraTest.settings
      s.setState({
        crossfadeEnabled: sec > 0,
        crossfadeDuration: sec > 0 ? sec : 5,
        crossfadeCurve: curve,
        continuePlayback: goesOn,
      })
    },
    { sec: crossfadeSec, curve, goesOn },
  )
}

export async function setRepeat(page, mode) {
  await page.evaluate((mode) => window.__auroraTest.player.setState({ repeatMode: mode }), mode)
}

/** Play `songs` (library song objects) as a queue from the first. */
export async function playQueue(page, songs) {
  await page.evaluate((songs) => {
    window.__auroraTest.player.getState().playSong(songs[0], songs, null)
  }, songs)
}

export async function next(page) {
  await page.evaluate(() => window.__auroraTest.player.getState().next())
}

/** Snapshot of what the page thinks is playing, plus how many Howler sounds are audible. */
export async function readState(page) {
  return page.evaluate(() => {
    const p = window.__auroraTest.player.getState()
    const howls = window.Howler?._howls ?? []
    return {
      songId: p.currentSong?.id ?? null,
      queueIndex: p.queueIndex,
      seek: p.seek,
      isPlaying: p.isPlaying,
      playingHowls: howls.filter((h) => h.playing()).length,
    }
  })
}

/** Sample readState every `everyMs` for `forMs`. */
export async function sample(page, forMs, everyMs = 250) {
  const out = []
  const end = Date.now() + forMs
  while (Date.now() < end) {
    out.push({ t: Date.now(), ...(await readState(page)) })
    await sleep(everyMs)
  }
  return out
}

/** Max seek reached per song id across samples. */
export function maxSeekBySong(samples) {
  const m = new Map()
  for (const s of samples) {
    if (s.songId == null) continue
    m.set(s.songId, Math.max(m.get(s.songId) ?? 0, s.seek))
  }
  return m
}

export { sleep }
