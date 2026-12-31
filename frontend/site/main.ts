/* Aurora's web page. Behind it runs the scene of the app itself: the same sky, ground, covers and wall. Scrolling only
   says which of the app's views is open, and the scene goes there by itself. */
import "@fontsource-variable/inter/opsz.css"
import "@/night/seekString.css"
import "./site.css"
import { litCss } from "@/night/ink"
import type { Levels } from "@/night/levels"
import { PLACEHOLDER_PALETTE, paletteFor, type Palette } from "@/night/palette"
import { browserHost, DEFAULT_LOOK, Scene, type QueueSpot } from "@/night/scene"
import { squircle } from "@/night/shape"
import { phoneShape } from "@/lib/phone"
import { Clock } from "./clock"
import { EACH, LINES } from "./lines"
import { FILES, system } from "./release"
import { seekBar } from "./seek"
import { LENGTH, SONGS } from "./songs"
import { fitWall, picked, type Pick, type Room } from "./wall"

const one = <T extends Element = HTMLElement>(selector: string, from: ParentNode = document) => from.querySelector<T>(selector)!
const all = <T extends Element = HTMLElement>(selector: string, from: ParentNode = document) => [...from.querySelectorAll<T>(selector)]
const root = document.documentElement
const reduced = matchMedia("(prefers-reduced-motion: reduce)")
const media = (kind: "covers" | "sound" | "levels", file: string) => new URL(`media/${kind}/${file}`, document.baseURI).href

/** a song nobody listens to makes room for the next after this long: so that the first visit sees more than one sky */
const GLIMPSE = 9

const covers = SONGS.map((song) => ({
  id: song.file,
  thumbUrl: media("covers", `${song.file}-160.webp`),
  heroUrl: media("covers", `${song.file}-480.webp`),
  letter: song.album[0],
  hue: 220,
}))
const queueOf = (songs: typeof SONGS) => songs.map((song) => ({ id: SONGS.indexOf(song) + 1, coverId: song.file, duration: LENGTH }))

// ---------- what plays ----------

/** The first ones are chosen for how different their skies are. */
const FIRST = ["76", "43", "193", "236", "165", "204", "90", "163", "191", "78", "41", "148"]
const opening = [...FIRST.map((file) => SONGS.find((s) => s.file === file)!), ...SONGS.filter((s) => !FIRST.includes(s.file))]

let queue = opening
let index = 0
let palette: Palette = PLACEHOLDER_PALETTE
let levels: Levels | null = null
let touched = false

const clock = new Clock(() => go(1))
const canvas = one<HTMLCanvasElement>("#sky")
const wall = one("[data-wall]")
const bar = one("[data-bar]")
const mini = one("[data-mini]")
let spots: QueueSpot[] = []

/** The sky is behind the quiet part from edge to edge: it is not drawn, and goes on from there when it is seen again. */
let covered = false
let waiting: ((now: number) => void) | null = null
const host = browserHost()
const frame = host.frame
host.frame = (draw) => {
  if (!covered) return frame(draw)
  waiting = draw
  return 0
}
function cover(on: boolean): void {
  covered = on
  root.toggleAttribute("data-covered", on)
  if (on || !waiting) return
  frame(waiting)
  waiting = null
}

let key = ""
const scene = new Scene(canvas, {
  covers,
  host,
  onFrame: (frame) => {
    spots = frame.queue
    if (frame.key !== key) {
      key = frame.key
      root.style.setProperty("--night-lit", litCss(key))
    }
  },
})
scene.setLook({ ...DEFAULT_LOOK, dim: false })
scene.setPosition(clock.position)
root.toggleAttribute("data-flat", !scene.gpu)
mini.style.clipPath = squircle(48, 48, 12)

const drawSeek = seekBar(one("[data-seek]"))
const paintBar = () =>
  drawSeek({
    position: clock.position(),
    getPosition: clock.position,
    duration: LENGTH,
    playing: clock.playing,
    onSeek: (to) => {
      clock.seek(to)
      paintBar()
    },
    levels,
    palette,
  })

async function fetchLevels(file: string): Promise<Levels | null> {
  const answer = await fetch(media("levels", `${file}.bin`))
  if (!answer.ok) return null
  const data = new Uint8Array(await answer.arrayBuffer())
  return { hz: 25, frames: Math.floor(data.length / 3), data }
}

function show(): void {
  const song = queue[index]
  const id = SONGS.indexOf(song) + 1
  scene.setSong(queueOf(queue), index, true)
  one("[data-title]").textContent = song.title
  one("[data-artist]").textContent = `${song.composer}, ${song.album}`
  one<HTMLImageElement>("img", mini).src = media("covers", `${song.file}-160.webp`)
  clock.load(media("sound", `${song.file}.m4a`))
  levels = null
  paintBar()
  const still = () => queue[index] === song
  void paletteFor(media("covers", `${song.file}-160.webp`)).then((found) => {
    if (!still()) return
    palette = found
    paintBar()
  })
  void fetchLevels(song.file).then((found) => {
    scene.setLevels(id, found)
    if (!still()) return
    levels = found
    paintBar()
  })
}

function go(by: number): void {
  index = (index + by + queue.length) % queue.length
  show()
}

function markPlaying(): void {
  const on = clock.playing && clock.sounding
  bar.toggleAttribute("data-on", on)
  root.toggleAttribute("data-sounding", on)
  one("[data-do=play]").setAttribute("aria-label", on ? "Pause" : "Play with sound")
  scene.setPlaying(clock.playing)
  paintBar()
}

async function playPause(): Promise<void> {
  touched = true
  if (clock.playing && clock.sounding) clock.pause()
  else await clock.play()
  markPlaying()
}

/** Somebody chose this song: from here on it is played, not only shown. */
async function choose(songs: typeof SONGS, at: number): Promise<void> {
  touched = true
  queue = songs
  index = at
  show()
  await clock.play()
  markPlaying()
}

one("[data-do=play]").addEventListener("click", () => void playPause())
one("[data-do=back]").addEventListener("click", () => {
  touched = true
  go(-1)
})
one("[data-do=next]").addEventListener("click", () => {
  touched = true
  go(1)
})
window.setInterval(() => {
  if (!clock.playing || clock.sounding || document.hidden) return
  const at = clock.position()
  if (at >= LENGTH || (!touched && at >= GLIMPSE && root.dataset.scene === "stage")) go(1)
}, 250)

// ---------- the wall and its sentence ----------

const pick: Pick = { kind: "", time: "" }
const NAMES = {
  kind: { "": "everything", piano: "piano", strings: "strings", orchestra: "orchestras" },
  time: { "": "any time", "0-1799": "before 1800", "1800-1850": "1800 to 1850", "1851-1999": "after 1850" },
} as const
const buttons = new Map(
  SONGS.map((song) => {
    const button = document.createElement("button")
    button.type = "button"
    button.dataset.id = song.file
    button.setAttribute("aria-label", `Play ${song.title} by ${song.composer}`)
    button.addEventListener("click", () => {
      const songs = picked(SONGS, pick)
      void choose(songs, songs.indexOf(song))
    })
    wall.append(button)
    return [song.file, button]
  }),
)

function wallRoom(): Room {
  const { x, y, width, height } = wall.getBoundingClientRect()
  return { x, y, width, height }
}

function layWall(): void {
  const songs = picked(SONGS, pick)
  const room = wallRoom()
  const places = fitWall(songs.length, room)
  scene.setBoxes(places.map((place, i) => ({ ...place, id: songs[i].file })))
  for (const button of buttons.values()) button.hidden = true
  places.forEach((place, i) => {
    const button = buttons.get(songs[i].file)!
    button.hidden = false
    button.style.cssText = `left:${place.x - room.x}px;top:${place.y - room.y}px;width:${place.size}px;height:${place.size}px;--cover:url(${media("covers", `${songs[i].file}-160.webp`)})`
  })
  one("[data-count]").textContent = !songs.length ? "None of these 46 albums fits." : songs.length === 1 ? "1 album." : `${songs.length} albums.`
}

function setPick(part: "kind" | "time", value: string): void {
  pick[part] = value
  const word = one(`[data-word=${part}]`)
  word.textContent = (NAMES[part] as Record<string, string>)[value]
  for (const button of all<HTMLButtonElement>(`[data-picks=${part}] button`)) button.setAttribute("aria-pressed", String(button.value === value))
  if (root.dataset.scene === "wall") layWall()
}

let shown = false
/** Once, and only if nobody was quicker: the sentence changes by itself, to show what it does. */
function showFilter(): void {
  if (shown || reduced.matches) return
  shown = true
  const steps: [number, "kind" | "time", string][] = [[1300, "kind", "piano"], [3000, "time", "1800-1850"]]
  const timers = steps.map(([after, part, value]) => window.setTimeout(() => root.dataset.scene === "wall" && setPick(part, value), after))
  one("#mix").addEventListener("pointerdown", () => timers.forEach(clearTimeout), { once: true })
}

for (const part of ["kind", "time"] as const) {
  one(`[data-picks=${part}]`).addEventListener("click", (event) => {
    const button = (event.target as Element).closest("button")
    if (!button) return
    shown = true
    setPick(part, button.value)
  })
}

// ---------- the lyrics ----------

const list = one("[data-lines]")
for (const [said, sound, english] of LINES) {
  const line = document.createElement("li")
  for (const [text, name, lang] of [[said, "said", "ja"], [sound, "sound", "ja-Latn"], [english, "english", "en"]]) {
    const span = document.createElement("span")
    span.className = name
    span.lang = lang
    span.textContent = text
    line.append(span)
  }
  list.append(line)
}
const lines = all("li", list)
let line = 1
function follow(): void {
  lines.forEach((item, i) => item.toggleAttribute("data-now", i === line))
  const now = lines[line]
  const middle = now.offsetTop + now.offsetHeight / 2
  list.style.setProperty("--up", `${Math.round(list.clientHeight / 2 - middle)}px`)
}
window.setInterval(() => {
  if (root.dataset.scene !== "words" || !clock.playing || document.hidden) return
  line = (line + 1) % lines.length
  follow()
}, EACH * 1000)
for (const button of all("[data-show]")) {
  button.addEventListener("click", () => {
    const on = button.getAttribute("aria-pressed") !== "true"
    button.setAttribute("aria-pressed", String(on))
    list.toggleAttribute(`data-no-${button.dataset.show}`, !on)
    follow()
  })
}

// ---------- scrolling chooses the view ----------

const scenes = all("[data-scene]")
const quiet = one("[data-quiet]")

function look(): void {
  const line = innerHeight * 0.6
  const box = quiet.getBoundingClientRect()
  // the ground of the quiet part is whole 14 % of a window below its top and above its end
  const whole = innerHeight * 0.14
  cover(box.top + whole <= 0 && box.bottom - whole >= innerHeight)
  root.toggleAttribute("data-quiet-here", box.top < innerHeight - 110 && box.bottom > innerHeight)
  const here = scenes.find((s) => {
    const { top, bottom } = s.getBoundingClientRect()
    return top <= line && bottom > line
  })
  const name = here?.dataset.scene ?? (box.top > 0 ? "words" : "end")
  if (name === root.dataset.scene) return
  root.dataset.scene = name
  scene.lift(name !== "wall")
  scene.setAside(name === "words" && innerWidth > 820)
  if (name === "wall") {
    layWall()
    showFilter()
  } else scene.setBoxes([])
  if (name === "words") follow()
  placeCover()
}

/** The cover stands between the words above it and the player. */
function placeCover(): void {
  const name = root.dataset.scene?.replace("wall", "stage") ?? "stage"
  const pin = one(`#${name} .pin`)
  const heading = one("h1, h2", pin).getBoundingClientRect()
  const more = one(".more", pin).getBoundingClientRect()
  // a narrow window has the cover between the heading and the rest, a wide one has it under both or beside them
  const between = more.top - heading.bottom > 100
  const words = between ? heading : name === "words" ? null : more
  scene.setTitleTop(between ? more.top - 8 : innerHeight - Math.min(126, innerHeight * 0.24), words ? words.bottom + 26 : undefined)
}

function measure(): void {
  // a phone's screen has far more dots than its graphics need to fill
  scene.setViewport(innerWidth, innerHeight, Math.min(devicePixelRatio, phoneShape() ? 1.25 : 1.75))
  const at = mini.getBoundingClientRect()
  scene.setChrome({ head: 0, mini: { x: at.x, y: at.y, width: 48, height: 48 }, glass: [] })
  if (root.dataset.scene === "wall") layWall()
  placeCover()
  follow()
}

/** The cover of the queue under a point of the window. */
const spotAt = (x: number, y: number) =>
  root.dataset.scene === "wall" ? undefined : [...spots].sort((a, b) => Math.abs(a.away) - Math.abs(b.away)).find((s) => Math.abs(x - s.x) < s.size / 2 && Math.abs(y - s.y) < s.size / 2)

addEventListener("scroll", look, { passive: true })
// the Tab key goes into a view that is not open yet: open it
document.addEventListener("focusin", (event) => {
  const view = (event.target as Element).closest<HTMLElement>(".scene")
  if (view && view.dataset.scene !== root.dataset.scene) scrollTo(0, view.offsetTop)
})
addEventListener("resize", measure)
document.addEventListener("visibilitychange", () => !document.hidden && scene.wake())
document.addEventListener("pointermove", (event) => {
  const button = (event.target as Element).closest<HTMLElement>("[data-wall] button")
  const box = button?.getBoundingClientRect()
  const finger = event.pointerType === "touch"
  scene.setPointer({
    x: event.clientX,
    y: event.clientY,
    overWall: !finger && root.dataset.scene === "wall",
    hover: finger ? null : (button?.dataset.id ?? null),
    tilt: box ? [(event.clientX - box.x) / box.width - 0.5, (event.clientY - box.y) / box.height - 0.5] : [0, 0],
  })
  const free = (event.target as Element).matches(".pin, .scene, main, body")
  root.toggleAttribute("data-over-cover", free && !!spotAt(event.clientX, event.clientY))
}, { passive: true })
one("main").addEventListener("click", (event) => {
  if ((event.target as Element).closest("a, button, h1, h2, p, ol, .quiet")) return
  const spot = spotAt(event.clientX, event.clientY)
  if (spot) void (spot.away ? choose(queue, spot.index) : playPause())
})

// ---------- the start ----------

const os = system()
if (os) {
  root.dataset.system = os
  for (const link of all<HTMLAnchorElement>("[data-get]")) {
    link.href = os === "windows" ? FILES.windows : "#install"
    link.textContent = os === "windows" ? "Download for Windows" : "Download for Linux"
  }
  for (const text of all("[data-os]")) text.textContent = os === "windows" ? "Linux too" : "Windows too"
}
for (const link of all<HTMLAnchorElement>("[data-file]")) link.href = FILES[link.dataset.file as keyof typeof FILES]
one("[data-credits]").append(
  ...SONGS.map((song) => {
    const item = document.createElement("li")
    item.textContent = `${song.composer}, ${song.title}, played by ${song.played}. ${song.painting} by ${song.painter}`
    return item
  }),
)

const motion = () => {
  scene.setReducedMotion(reduced.matches)
  if (!clock.sounding) clock.runSilently(!reduced.matches)
  markPlaying()
}
reduced.addEventListener("change", motion)
show()
measure()
look()
motion()
void document.fonts.ready.then(measure)
root.toggleAttribute("data-ready", true)
