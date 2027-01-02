/* The emulator, and the window through the debugger every web view offers; for drive.mjs and pictures.mjs. */
import { execFileSync } from "node:child_process"
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs"

export let out = "out"
export function into(dir) {
  out = dir
  mkdirSync(out, { recursive: true })
}
export const APP = "app.aurora.music"

export const sleep = (s) => new Promise((done) => setTimeout(done, s * 1000))
const started = Date.now()
export function log(...parts) {
  const line = `[${((Date.now() - started) / 1000).toFixed(1).padStart(7)}] ${parts.join(" ")}`
  console.log(line)
  appendFileSync(`${out}/run.log`, `${line}\n`)
}
export function adb(...args) {
  try {
    return execFileSync("adb", args, { encoding: "utf8", maxBuffer: 1 << 28, timeout: 120000 }).trim()
  } catch (e) {
    return `adb failed: ${String(e.stderr || e.message).trim().slice(0, 300)}`
  }
}
export const sh = (command) => adb("shell", command)
export const shot = (name) => writeFileSync(`${out}/${name}.png`, execFileSync("adb", ["exec-out", "screencap", "-p"], { maxBuffer: 1 << 28 }))
/** How bright a strip across the screen is, 0 to 255; `from` and `to` are parts of the height. */
export function bright(from, to, raw = execFileSync("adb", ["exec-out", "screencap"], { maxBuffer: 1 << 28 })) {
  const [width, height] = [raw.readUInt32LE(0), raw.readUInt32LE(4)]
  // the head's length differs between versions of Android
  const pixels = raw.subarray(raw.length - width * height * 4)
  let [sum, count] = [0, 0]
  for (let i = Math.floor(from * height) * width; i < Math.floor(to * height) * width; i += 7) {
    sum += Math.max(pixels[i * 4], pixels[i * 4 + 1], pixels[i * 4 + 2])
    count++
  }
  return Math.round(sum / count)
}
export const key = (code) => sh(`input keyevent ${code}`)

// ── the window, through the debugger every web view offers ──
export let socket
let seq = 0
const waiting = new Map()
export async function connect() {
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
export function send(method, params = {}) {
  const id = ++seq
  socket.send(JSON.stringify({ id, method, params }))
  return new Promise((done) => {
    const timer = setTimeout(() => done({ timeout: true }), 8000)
    waiting.set(id, (m) => (clearTimeout(timer), waiting.delete(id), done(m)))
  })
}
/** Run `body` (an async function body) in the window. */
export async function page(body) {
  const m = await send("Runtime.evaluate", { expression: `(async () => { ${body} })()`, awaitPromise: true, returnByValue: true, userGesture: true })
  if (m.timeout) return "no answer from the window"
  if (m.result?.exceptionDetails) return `error: ${m.result.exceptionDetails.exception?.description?.split("\n")[0]}`
  return m.result?.result?.value
}
export async function until(what, body, seconds = 60) {
  for (let i = 0; i < seconds * 2; i++) {
    const value = await page(body)
    if (value && !String(value).startsWith("error")) return value
    await sleep(0.5)
  }
  log(`NOT SEEN: ${what}`)
  shot(`missing-${what.replace(/\W+/g, "-")}`)
  return null
}
export const api = (path) =>
  page(`const r = await fetch(window.__AURORA_BASE_URL__ + "/api${path}", { headers: { "X-Aurora-Token": window.__AURORA_TOKEN__ } }); return (await r.json()).data`)
export const click = (selector, text = "") =>
  page(`const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find((e) => e.textContent.includes(${JSON.stringify(text)})); el?.click(); return !!el`)

/** Say yes to whatever the system asks, until `body` is true in the window. */
export async function allowUntil(body, seconds = 60) {
  const end = Date.now() + seconds * 1000
  while (Date.now() < end) {
    if ((await page(body)) === true) return true
    if (!(await tapSystem(["permission_allow_button", "permission_allow_all_button"]))) await sleep(1)
  }
  return false
}

/** Tap a button of a system dialog, found by its resource id. */
export async function tapSystem(ids) {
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

