/* The scene: where every cover, light and pane of glass is this frame. It takes plain inputs, keeps the motion, and
   hands the renderer one description per frame. It knows nothing about React, the stores or the page. */
import { CELL, COLS, Floor, NEAR, ROWS } from "./floor"
import { calm, calmAt, levelsAt, type Levels, type Levels4 } from "./levels"
import { clamp, lerp, smooth } from "./math"
import {
  drawSquare,
  landOf,
  loadCover,
  OWN_PALETTE,
  paletteOfImage,
  PLACEHOLDER_PALETTE,
  rememberPalette,
  skyOver,
  type Palette,
  type RGB,
} from "./palette"
import { rgb } from "./ink"
import type { Aurora } from "./shaders"
import { createRoom, HERO_LAYERS, SHARP_LAYERS, SHARP_SIZE, type GlassPane, type Room, type RoomFrame, type RoomOptions, type Sprite } from "./room"
import { bend } from "./shape"
import { changing, depth, GROUND, inSight, oneMove, Shelf, STANDS, type ShelfSongs } from "./shelf"
import { glide, spring, step, type Spring } from "./spring"
import type { Box } from "./layout"

export type Mode = "full" | "calm" | "off"

/** what stands on the ground of a page: covers above its list, a wall of covers, or nothing */
export type Ground = "covers" | "wall" | "none"

/** The large picture of a cover that did not come is asked for again after this. */
const AGAIN_MS = 5000

const LENS: RoomFrame["lens"] = [0.36, 20, 0, 2.4]
/** a phone's panes are small and lie on the dim end of the ground: clearer, or they are gray cards */
const PHONE_LENS: RoomFrame["lens"] = [1.45, 30, 0.9, 8.5]

/** what people may turn down or off in the look */
export interface Look {
  pulse: "off" | "soft" | "strong"
  /** the standing and the wall's covers move with the bass */
  bass: boolean
  /** covers lying on the ground */
  floor: boolean
  /** the aurora's brightness, 1 as designed */
  brightness: number
  /** the room dims when nobody has moved for a while */
  dim: boolean
  aurora: Aurora
  /** the horizon lies low on every page: the sky goes on behind lists and walls */
  around: boolean
}

export const DEFAULT_LOOK: Look = { pulse: "soft", bass: true, floor: true, brightness: 1, dim: true, aurora: "ribbons", around: false }

export interface SceneCover {
  /** stable: the same album keeps the same id */
  id: string
  /** the 160 px cover, or null for a lettered sleeve */
  thumbUrl: string | null
  /** the 480 px cover */
  heroUrl: string | null
  letter: string
  /** hue of the lettered sleeve */
  hue: number
}

export interface SceneSong {
  id: number
  coverId: string
  duration: number
}

/** Where a cover should stand, in the coordinates of the scrolling wall. */
export interface TargetBox extends Box {
  id: string
}

/** A box of the page that is drawn as glass. */
export interface GlassBox {
  key: "top" | "back" | "bar"
  x: number
  y: number
  w: number
  h: number
  r: number
  frost: number
}

export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

export interface Chrome {
  /** height of the header: the wall scrolls under it */
  head: number
  /** the small cover in the player bar, from which Now Playing lifts */
  mini: Rect
  glass: GlassBox[]
}

/** A cover of the queue that can be pressed in Now Playing. */
export interface QueueSpot {
  index: number
  /** places from the current song */
  away: number
  x: number
  y: number
  size: number
  alpha: number
  /** 0..1, how far it has come up into the hand */
  up?: number
}

/** A cover of the queue in the hand: which one, the place it would stand in (counted from the current song), its middle
 *  in the window, and how large it was when it was taken. */
export interface Held {
  index: number
  place: number
  x: number
  y: number
  size: number
}

/** Where a page's own covers stand: the middle of the one in front, the ground under it, and its size. */
export interface ShelfPlace {
  x: number
  foot: number
  size: number
  /** where the page begins: left of it, behind the side bar, the sky goes on */
  left?: number
  /** as large as in the song page, on the same ground, but not lower than foot: x and size do not count */
  whole?: boolean
}

/** What the page may want to know about a frame, to move its own elements. Write it to the DOM; never to React state. */
export interface SceneFrame {
  /** 0 on the wall, 1 in Now Playing */
  lifted: number
  flying: boolean
  idle: boolean
  /** what the controls take their colour from for the current song, as a CSS colour: never silver */
  key: string
  /** the colours of the sky from left to right; the same array until they change */
  sky: RGB[]
  queue: QueueSpot[]
  /** the covers above the page's list */
  shelf: QueueSpot[]
  /** the colour of the land under a list, as a CSS colour */
  land: string
  /** where that land begins: below `y` from `x` on; `a` is how much of it there is */
  shore: { x: number; y: number; a: number }
  /** 0..1, how far the cover has stepped aside for the lyrics */
  aside: number
}

export interface Pointer {
  x: number
  y: number
  /** a mouse is over the wall (not over the header or a panel) */
  overWall: boolean
  hover: string | null
  tilt: [number, number]
}

/** Everything the scene needs from the browser, so that tests can stand in for it. */
export interface SceneHost {
  now(): number
  frame(callback: (now: number) => void): number
  cancelFrame(id: number): void
  later(callback: () => void, ms: number): number
  cancelLater(id: number): void
  createRoom(canvas: HTMLCanvasElement, tiles: number, layers: number, options: RoomOptions): Room | null
  loadCover(url: string): Promise<CanvasImageSource>
  /** a square canvas holding the picture, or the lettered sleeve when there is none */
  picture(size: number, image: CanvasImageSource | null, cover: SceneCover): HTMLCanvasElement
  palette(image: CanvasImageSource): Palette
}

/** A sleeve that waits for its cover: dark card, lit from the sky, with the ring a record has pressed into it. */
function emptySleeve(g: CanvasRenderingContext2D, size: number): void {
  const c = size / 2
  const card = g.createLinearGradient(0, 0, size * 0.4, size)
  card.addColorStop(0, "rgb(70 84 100)")
  card.addColorStop(0.4, "rgb(46 53 68)")
  card.addColorStop(1, "rgb(28 32 44)")
  g.fillStyle = card
  g.fillRect(0, 0, size, size)
  const ring = (r: number, width: number, strength: number) => {
    // the far side of a groove catches the light, the near side lies in shadow
    for (const [shift, colour] of [[0.8, "196 214 232"], [-0.8, "4 6 12"]] as const) {
      g.strokeStyle = `rgb(${colour} / ${strength})`
      g.lineWidth = (width * size) / 440
      g.beginPath()
      g.arc(c, c + (shift * size) / 440, r * size, 0, Math.PI * 2)
      g.stroke()
    }
  }
  ring(0.455, 2.4, 0.16)
  ring(0.44, 1.2, 0.08)
  ring(0.18, 2, 0.2)
}

function picture(size: number, image: CanvasImageSource | null, cover: SceneCover): HTMLCanvasElement {
  const canvas = document.createElement("canvas")
  canvas.width = canvas.height = size
  // kept in memory: the palette is read back from it, which stalls a canvas that lives on the graphics card
  const g = canvas.getContext("2d", { willReadFrequently: true })!
  if (image) {
    drawSquare(g, image, size)
    return canvas
  }
  if (!cover.letter) {
    emptySleeve(g, size)
    return canvas
  }
  g.fillStyle = `oklch(.32 .07 ${cover.hue})`
  g.fillRect(0, 0, size, size)
  g.fillStyle = `oklch(.8 .1 ${cover.hue})`
  g.font = `600 ${size * 0.46}px "Inter Variable", Inter, sans-serif`
  g.textAlign = "center"
  g.textBaseline = "middle"
  g.fillText(cover.letter || "?", size / 2, size * 0.53)
  return canvas
}

export const browserHost = (): SceneHost => ({
  now: () => performance.now(),
  frame: (callback) => requestAnimationFrame(callback),
  cancelFrame: (id) => cancelAnimationFrame(id),
  later: (callback, ms) => window.setTimeout(callback, ms),
  cancelLater: (id) => window.clearTimeout(id),
  createRoom,
  loadCover,
  picture,
  palette: paletteOfImage,
})

/** Used where there is no 3D graphics: the motion still runs, and the page shows plain covers. */
const NO_ROOM: Room = {
  layers: 0,
  size: () => {},
  draw: () => {},
  thumb: () => {},
  thumbsDone: () => {},
  cover: () => {},
  coversDone: () => {},
  sharp: () => {},
  sharpDone: () => {},
  floorPicture: () => {},
  floorDone: () => {},
  floorRow: () => {},
  dispose: () => {},
}

interface Sleeve {
  cover: SceneCover
  /** wall layer */
  i: number
  /** position, size, visibility and lift, with their speeds and targets */
  x: number
  y: number
  z: number
  v: number
  l: number
  vx: number
  vy: number
  vz: number
  vv: number
  vl: number
  tx: number
  ty: number
  tz: number
  tv: number
  k: number
  palette: Palette
  /** its picture is in its layer, mipmaps and all: until then the layer may hold another cover's */
  ready: boolean
  /** the address of the picture in its layer, null for a lettered sleeve */
  shown: string | null
}

const sleeve = (cover: SceneCover, i: number): Sleeve => ({
  cover, i, x: 0, y: 0, z: 100, v: 0, l: 0, vx: 0, vy: 0, vz: 0, vv: 0, vl: 0,
  tx: 0, ty: 0, tz: 100, tv: 0, k: 100, palette: PLACEHOLDER_PALETTE, ready: false, shown: null,
})

/** A cover that is in the hand, or on its way from there to its place. */
interface Hand {
  /** its song's index in the queue, and how many places that is from the current one */
  i: number
  d: number
  held: boolean
  x: Spring
  y: Spring
  size: Spring
  up: Spring
}

interface KeyLight {
  p: [number, number]
  c: RGB
  i: number
}

interface HeroLayer {
  n: number
  ok: boolean
  /** its picture is there, its mipmaps are not */
  fresh?: boolean
  at: number
  /** the light of the cover */
  tint: RGB
  /** holds a lettered sleeve, as the cover had no address */
  lettered?: boolean
}

/** ms between two frames that are too many: under 45 a second */
const LATE = 22.5
/** while pictures arrive one by one, their mipmaps are made at most this often */
const MIP_EVERY = 100

/** What tells one picture from another: a cover may get a new one, and two may share theirs. */
const pictureOf = (cover: SceneCover) => cover.thumbUrl ?? cover.id

/** A library that grows an album at a time must not rebuild the renderer each time. */
const roomFor = (covers: number) => Math.max(1, Math.ceil(covers / 64)) * 64

/** The ring of light that leaves a song's cover when it starts: how bright, how wide, how fast it dies and after how
 *  many seconds it is gone. "strong" is the prototype's. */
const PULSES = {
  soft: { gain: 0.4, width: 0.6, decay: 4.5, life: 0.9 },
  strong: { gain: 1, width: 1, decay: 2.6, life: 1.5 },
}
/** pictures the floor waits for while others are still loading */
const FLOOR_AT_LEAST = 64
/** places to each side of the current song that are drawn standing */
const BEHIND = 5
const AHEAD = 5
/** places from the current song that are in sight, and where a cover can be let go */
const IN_REACH = [-3, -2, -1, 1, 2, 3]
/** how much larger a cover in the hand is */
const IN_HAND = 0.08
/** With the sky all around, how much the ground of a page climbs: so its covers reach the horizon, and are seen from
 *  further above */
const LEAN = 0.09
/** px between the current cover and the words under it, and above it */
const TITLE_GAP = 6
const HEADROOM = 24
/** the song page's camera: how far it is tilted, how high it stands, and how far away the current cover is */
const TILT = 1.602
const EYE = 262
const FOOT = 2250
/** how far out on the ground a wall of covers lies before it stands up */
const LIES = 1100
const DARK: RGB = [0, 0, 0]
const rgbOf = ([r, g, b]: RGB) => `rgb(${r} ${g} ${b})`
const mix3 = (a: RGB, b: RGB, t: number) => a.map((v, i) => lerp(v, b[i], t)) as RGB

/** Everything on the ground is drawn for the whole window around `from`, then made `k` times as large around `to`. */
interface View {
  /** size of the front cover in the song page */
  size: number
  from: [number, number]
  to: [number, number]
  k: number
  /** 1 on a page, 0 in the song page */
  w: number
  /** the same for the ground and the sky: with the sky all around they stay as in the song page */
  far: { k: number; to: [number, number] }
  /** the same for a wall of covers, which lies back into the ground when the song page opens */
  wall: { k: number; to: [number, number] }
}

export interface SceneOptions {
  covers: SceneCover[]
  onFrame?: (frame: SceneFrame) => void
  /** the canvas, right after it was drawn: only then can its picture be read */
  onPicture?: (canvas: HTMLCanvasElement) => void
  allowSoftware?: boolean
  host?: SceneHost
}

export class Scene {
  private canvas: HTMLCanvasElement
  private host: SceneHost
  private onFrame: (frame: SceneFrame) => void
  private onPicture: (canvas: HTMLCanvasElement) => void
  private allowSoftware: boolean
  private room: Room = NO_ROOM
  private capacity = 0
  private disposed = false

  // covers
  private sleeves: Sleeve[] = []
  private byId = new Map<string, Sleeve>()
  private placed = false
  private tiles = new Float32Array(8)
  private floor = new Floor()
  /** the pictures that are to lie on the ground; empty: whatever is held */
  private wanted = new Set<string>()
  /** the floor was drawn in the last frame */
  private floorSeen = false
  private heroes = new Map<string, HeroLayer>()
  /** a large picture came in and has no mipmaps yet */
  private heroNew = false
  /** the larger pictures of the covers that are in sight on a wall, by their address */
  private sharp = new Map<string, HeroLayer>()
  private sharpNew = false
  private sharpComing = 0
  private scrolledAt = 0
  private waiting: Sleeve[] = []
  private loading = 0
  /** bumped when every picture has to be loaded again, so that late arrivals are dropped */
  private generation = 0
  /** uploaded pictures that still wait for their mipmaps */
  private uploaded: Sleeve[] = []
  private mippedAt = 0
  private nobody: Sleeve = { ...sleeve({ id: "", thumbUrl: null, heroUrl: null, letter: "", hue: 0 }, 0), palette: OWN_PALETTE }

  // inputs
  private width = 1
  private height = 1
  private dpr = 1
  private glassDpr = 0
  private head = 0
  private mini: Rect = { x: 0, y: 0, width: 48, height: 48 }
  private glassBoxes: GlassBox[] = []
  private scroll = 0
  private queue: SceneSong[] = []
  private index = 0
  /** repeat-all: the standing covers go round at both ends */
  private loop = false
  private playing = false
  private position: () => number = () => 0
  private levels = new Map<number, Levels | null>()
  private calms = new Map<number, Float32Array>()
  private mode: Mode = "full"
  private look: Look = DEFAULT_LOOK
  private reduced = false
  private cursor: [number, number] = [-999, -999]
  private hover: Sleeve | null = null
  private hoverIn = false
  private press: Sleeve | null = null
  private tilt: [number, number] = [0, 0]

  // motion
  private now = spring(0, 0.78)
  private house = spring(0.6, 0.5)
  private torch = spring(0, 0.3)
  private dark = spring(0, 1.1)
  private slide = spring(0, 0.55)
  /** how far the covers were from the current song when a finger took them; null without one */
  private pushed: number | null = null
  private show = spring(1, 0.6)
  private power = spring(0, 0.5)
  private fade = spring(1, 0.7)
  private aside = spring(0, 0.62)
  /** 1 on a page whose songs stand on the ground above their list */
  private land = spring(0, 0.4)
  /** 1 while a page's wall of covers stands, 0 while it lies in the ground: there it comes from, and there it goes */
  private rise = spring(1, 0.5)
  /** 1 on every page, 0 where the song page's world is there from the start */
  private near = 1
  private shelf = new Shelf()
  /** standing covers on their way after a song was moved in the queue, by the song's place in it: `d` counts from the
   *  current song */
  private moves = new Map<number, { d: number; off: Spring; /** seconds until it is dealt from behind the current cover */ wait?: number }>()
  /** those of the order before, on their way behind the current cover */
  private gathered: { e: Sleeve; at: Spring }[] = []
  private hands: Hand[] = []
  /** the song page's world as it was drawn last */
  private view: View | null = null
  private place: ShelfPlace = { x: 0, foot: 0, size: 1 }
  /** the place as it is now: it follows the page's softly */
  private stands: ShelfPlace | null = null

  private earth: RGB = landOf(OWN_PALETTE.pal)
  private shelfWanted = false
  /** what the page that is here, or on its way, has below it */
  private coming: Ground = "wall"
  /** how much of a wall is in sight */
  private wallSeen = 0
  /** when a page's wall began to come up */
  private wallCame = -Infinity
  /** A cover on its way between its place on a wall and the front of a page's shelf: its middle and size on the wall, in
   *  the window. */
  private flight: { id: string; x: number; y: number; size: number } | null = null
  /** where the covers of a wall stood when it went, and when that was */
  private left = { at: -1e4, boxes: new Map<string, { x: number; y: number; size: number }>() }
  private hoverAt = 0
  /** where the words under the current cover begin, and the lowest line it may stand on, on its way there */
  private titleAt = Infinity
  /** px that are kept free above it */
  private above = HEADROOM
  private clear: number | null = null
  /** the song page was opened from the shelf: its covers are the ones that walk */
  /** the song page grows out of the shelf: its whole row of covers, or only the one in front */
  private walks: "row" | "front" | false = false
  private keys: [KeyLight, KeyLight] = [
    { p: [0, 0], c: DARK, i: 0 },
    { p: [0, 0], c: DARK, i: 0 },
  ]
  private cueId: number | null = null
  private ring = -1
  private ringP: [number, number] = [0, 0]
  private bass = 0
  private mid = 0
  private treb = 0
  private loud = 0
  private pal: RGB[] = OWN_PALETTE.pal
  private skyOf: Palette = OWN_PALETTE
  private sky: RGB[] = OWN_PALETTE.pal
  private q = 1
  private slowN = 0
  /** ms the picture stays smaller before the full one is tried again; longer after every time that did not last */
  private patience = 8000
  private smallerAt = 0
  /** when the page last asked for a frame, drawn or not, and how many of them came late in one scroll */
  private askedAt = 0
  private late = 0
  private strainedAt = -1e6
  private tickN = 0
  private envWindow = new Uint8Array(64)
  /** 0..1: how bright the aurora is over the window's width, on its way to what the song says */
  private heard = new Float32Array(64).fill(0.35)
  private t = 0
  private fly = 0
  private last = 0
  private idleAt = 0
  private rolledAt = -1e4
  /** a frame somebody waits for */
  private due = false
  private tilesShown = 0
  private awake = 0
  private still = false
  private rested = false
  /** frames were left out on purpose since the last one: how long that took says nothing about the machine */
  private skipped = false
  private raf = 0
  private slow = 0
  private lv: Levels4 = [0, 0, 0, 0]

  constructor(canvas: HTMLCanvasElement, options: SceneOptions) {
    this.canvas = canvas
    this.host = options.host ?? browserHost()
    this.onFrame = options.onFrame ?? (() => {})
    this.onPicture = options.onPicture ?? (() => {})
    this.allowSoftware = options.allowSoftware ?? false
    this.idleAt = this.host.now() // whoever opened the page is here
    this.setCovers(options.covers)
  }

  /** false where the covers have to be shown as plain pictures */
  get gpu(): boolean {
    return this.room !== NO_ROOM
  }

  /** how many covers the graphics can hold, once a renderer is there */
  get layers(): number {
    return this.room.layers
  }

  // ---------- inputs ----------

  /** The covers to hold. One that stays keeps its layer, its place and its picture; only new ones are loaded, into
   *  the layers of those that left. `expected` makes room at once for as many as are coming. */
  setCovers(covers: SceneCover[], expected = covers.length): void {
    const old = this.byId
    const used = new Set(covers.flatMap((c) => old.get(c.id)?.i ?? []))
    let free = 0
    const layer = () => {
      while (used.has(free)) free++
      used.add(free)
      return free
    }
    const fresh: Sleeve[] = []
    this.sleeves = covers.map((cover) => {
      const was = old.get(cover.id)
      const e = was ?? sleeve(cover, layer())
      // another port or another picture: the old one shows until the new one is here
      if (!was || was.cover.thumbUrl !== cover.thumbUrl) fresh.push(e)
      e.cover = cover
      return e
    })
    this.byId = new Map(this.sleeves.map((e) => [e.cover.id, e]))
    if (this.hover && !this.byId.has(this.hover.cover.id)) this.hover = null
    if (this.press && !this.byId.has(this.press.cover.id)) this.press = null
    const count = Math.max(covers.length, expected)
    if (!this.capacity || count > this.capacity) {
      // a new renderer has no pictures at all
      this.sleeves.forEach((e, i) => (e.i = i))
      this.makeRoom(roomFor(count))
      this.loadAll()
    } else {
      this.waiting = this.waiting.filter((e) => this.byId.get(e.cover.id) === e && !fresh.includes(e))
      this.waiting.push(...fresh)
      this.uploaded = this.uploaded.filter((e) => this.byId.get(e.cover.id) === e)
      this.loadMore()
    }
    this.stockFloor()
    this.wake()
  }

  /** The covers that are to lie on the ground, whichever else are held. One that lies there stays when it is held no
   *  more. */
  setFloor(covers: SceneCover[]): void {
    this.wanted = new Set(covers.map(pictureOf))
  }

  /** Where each cover of the mix goes. A cover without a box leaves the wall. */
  setBoxes(boxes: TargetBox[]): void {
    const stood = this.sleeves.some((e) => e.tv)
    if (!boxes.length && stood) this.leaveWall()
    if (boxes.length && !stood) this.wallCame = this.host.now()
    this.rise.t = boxes.length ? 1 : 0
    this.rise.r = boxes.length ? 0.5 : 0.42
    for (const e of this.sleeves) e.tv = 0
    for (const box of boxes) {
      const e = this.byId.get(box.id)
      if (!e) continue
      e.tx = box.x
      e.ty = box.y
      e.tz = box.size
      if (e.v < 0.02) {
        e.x = e.tx
        e.y = e.ty
        e.z = e.tz
      }
      e.tv = 1
      const d = Math.hypot(e.tx - this.width / 2, e.ty - this.scroll - this.height / 2) / this.height
      e.k = (2 * Math.PI) / (0.42 + Math.min(d, 1.4) * 0.22)
    }
    // the first wall is simply there; later ones move
    if (!this.placed && boxes.length) {
      this.placed = true
      this.rise.v = 1
      for (const e of this.sleeves) e.v = e.tv
    }
    this.wake()
  }

  /** `glassDpr`: where the glass is drawn with more dots than the picture behind it */
  setViewport(width: number, height: number, dpr: number, glassDpr = 0): void {
    this.width = width
    this.height = height
    this.dpr = dpr
    this.glassDpr = glassDpr
    this.wake()
  }

  setChrome(chrome: Chrome): void {
    this.head = chrome.head
    this.mini = chrome.mini
    this.glassBoxes = chrome.glass
    this.wake()
  }

  setScroll(y: number): void {
    // a wall that has gone fades out where it was seen
    if (!this.sleeves.some((e) => e.tv)) {
      for (const e of this.sleeves) {
        e.y += y - this.scroll
        e.ty += y - this.scroll
      }
    }
    if (y !== this.scroll) this.scrolledAt = this.host.now()
    this.scroll = y
    this.touch()
  }

  /** The queue and the song in it that is current. With `loop` the queue has no ends. */
  setSong(queue: SceneSong[], index: number, loop = false): void {
    const changed = queue[index]?.id !== this.queue[this.index]?.id
    const n = queue.length
    const move = n === this.queue.length ? oneMove(n, (i) => this.queue[i].id, (i) => queue[i].id) : null
    // one song was moved: the others change places around the current one, before another may become it
    if (move) this.changePlaces(move, queue, move.to(this.index), loop)
    else if (this.queue.length !== n || queue.some((s, i) => s.id !== this.queue[i].id)) {
      this.moves.clear()
      this.hands = []
      this.gathered = []
      if (!changed && n === this.queue.length) this.dealAnew(queue, index, loop)
      else if (!changed && !loop && index === this.queue.length - 1 && n > index + 1)
        // the last song has others after it now
        this.dealOut(Array.from({ length: Math.min(AHEAD, n - index - 1) }, (_, k) => ({ d: k + 1, i: index + k + 1 })))
    }
    let on = index - this.index
    // the same queue going past an end: carry the carousel on, not back through the whole queue
    if (loop && this.cueId !== null && n > 1 && n === this.queue.length && queue.every((s, i) => s.id === this.queue[i].id)) {
      on = this.placeOf(index, this.index, n, true)
      this.slide.v += index - this.index - on
    }
    if (on) this.goOn(on, index, n, loop)
    this.loop = loop
    this.queue = queue
    this.index = index
    this.slide.t = index
    if (changed) {
      // the first song is already in its place, and lights up without a ripple
      const first = this.cueId === null
      if (first) this.slide.v = index
      this.ignite()
      if (first) this.ring = -1
    }
    this.wake()
  }

  /** how many places a song is from the current one; on repeat the shorter way round */
  private placeOf(i: number, from: number, n: number, loop: boolean): number {
    const on = (((i - from) % n) + n) % n
    if (!loop || n < 2) return i - from
    return on <= AHEAD ? on : n - on <= BEHIND || on > n / 2 ? on - n : on
  }

  /** The queue is in another order and its song goes on: the covers beside it gather behind it, as a deck, and are dealt
   *  out again in the new order. */
  private dealAnew(queue: SceneSong[], index: number, loop: boolean): void {
    const n = queue.length
    const around = (from: number) =>
      Array.from({ length: BEHIND + AHEAD + 1 }, (_, k) => k - BEHIND).flatMap((d) => {
        const at = from + d
        return !d || (loop ? Math.abs(d) * 2 > n : at < 0 || at >= n) ? [] : [{ d, i: ((at % n) + n) % n }]
      })
    if (this.isSeen()) this.gathered = around(this.index).map(({ d, i }) => ({ e: this.sleeveAt(i), at: { ...spring(0, 0.3), v: d } }))
    this.dealOut(around(index))
    this.slide.v += index - this.index
    this.queue = queue
    this.index = index
  }

  private isSeen(): boolean {
    return this.now.v > 0.02 && !this.reduced && this.mode !== "off"
  }

  /** These covers come out from behind the current one, the song `i` to the place `d` from it. */
  private dealOut(places: { d: number; i: number }[]): void {
    if (!this.isSeen()) return
    for (const { d, i } of places) this.moves.set(i, { d, off: { ...spring(0, 0.42), v: -d }, wait: 0.12 + 0.035 * Math.abs(d) })
  }

  private changePlaces(move: NonNullable<ReturnType<typeof oneMove>>, queue: SceneSong[], index: number, loop: boolean): void {
    const n = queue.length
    const moves = new Map<number, { d: number; off: Spring }>()
    for (let i = 0; i < n; i++) {
      const was = move.from(i)
      const on = this.moves.get(was)
      const from = on ? on.d + on.off.v : inSight(this.placeOf(was, this.index, n, loop))
      const d = inSight(this.placeOf(i, index, n, loop))
      if (Math.abs(from - d) > 1e-3) moves.set(i, { d, off: { ...changing(from - d), s: on?.off.s ?? 0 } })
    }
    this.moves = moves
    for (const hand of this.hands) {
      hand.i = move.to(hand.i)
      hand.d = this.placeOf(hand.i, index, n, loop)
    }
    this.slide.v += index - this.index
    this.queue = queue
    this.index = index
  }

  /** Another song becomes the current one, `on` places further: covers still on their way go on from where they are. */
  private goOn(on: number, index: number, n: number, loop: boolean): void {
    for (const [i, move] of this.moves) {
      const d = inSight(this.placeOf(i, index, n, loop))
      move.off.v += move.d - on - d
      move.d = d
    }
    for (const hand of this.hands) hand.d -= on
  }

  /** A cover of the queue is in the hand, or nothing any more: then it goes to its place from where it is. */
  setHeld(held: Held | null): void {
    let hand = this.hands.find((h) => h.held)
    if (hand && !held) {
      hand.held = false
      hand.up.t = 0
      this.moves.delete(hand.i)
    } else if (held) {
      const { index: i, place: d, x, y, size } = held
      // taken again on its way back, it is still a little up
      hand ??= this.hands.find((h) => h.i === i)
      if (!hand) this.hands.push((hand = { i, d, held: true, x: spring(x, 0.34), y: spring(y, 0.34), size: spring(size, 0.34), up: spring(0, 0.24) }))
      Object.assign(hand, { i, d, held: true })
      Object.assign(hand.x, { v: x, t: x, s: 0 })
      Object.assign(hand.y, { v: y, t: y, s: 0 })
      hand.up.t = 1
      this.moves.delete(i)
    }
    this.touch()
  }

  /** The place in sight, counted from the current song, that is nearest to x: never the current one's. */
  placeAt(x: number): number {
    const { view } = this
    if (!view) return 1
    const off = (d: number) => Math.abs(this.spotAt(d, view)[0] - x)
    return IN_REACH.reduce((best, d) => (off(d) < off(best) ? d : best))
  }

  setPlaying(playing: boolean): void {
    if (playing === this.playing) return
    this.playing = playing
    if (playing) this.ignite()
    this.wake()
  }

  /** How far into the current song we are, in seconds. Asked every frame. */
  setPosition(position: () => number): void {
    this.position = position
    this.wake()
  }

  setLevels(songId: number, levels: Levels | null): void {
    this.levels.delete(songId)
    this.levels.set(songId, levels)
    this.calms.delete(songId)
    if (this.levels.size > 12) {
      const oldest = this.levels.keys().next().value as number
      this.levels.delete(oldest)
      this.calms.delete(oldest)
    }
    this.wake()
  }

  setMode(mode: Mode): void {
    this.mode = mode
    this.wake()
  }

  setLook(look: Look): void {
    this.look = look
    if (look.pulse === "off") this.ring = -1
    this.wake()
  }

  /** px from the current cover to the next one, or 0 while nothing is drawn. */
  stride(): number {
    const { view } = this
    return view ? this.spotAt(1, view)[0] - this.spotAt(0, view)[0] : 0
  }

  /** A finger pushes the standing covers `along` places from where it took them, or the whole page down by a part of
   *  its way to the bar. */
  push(along: number, down: number): void {
    this.pushed ??= this.slide.v - this.index
    const at = this.index + this.pushed + along
    Object.assign(this.slide, { v: at, t: at, s: 0 })
    Object.assign(this.now, { v: 1 - down, t: 1 - down, s: 0 })
    this.wake()
  }

  /** It lets go at a speed of so many places a second: the covers return to the current song. */
  unpush(speed: number): void {
    this.pushed = null
    Object.assign(this.slide, { t: this.index, s: speed })
    this.now.t = 1
    this.wake()
  }

  setReducedMotion(reduced: boolean): void {
    this.reduced = reduced
    this.wake()
  }

  /** Open or close Now Playing. */
  lift(on: boolean): void {
    const { slide, shelf } = this
    const was = this.now.t > 0.5
    if (on && !was) {
      // the page has this song and shows its covers: walk to them. The shelf turns to the song on the way
      const at = this.shelfInSight ? shelf.find(this.queue[this.index]?.id ?? -1) : -1
      if (this.now.v < 0.02) this.walks = this.wayTo(at)
      if (this.walks === "front") slide.v = slide.t
      if (this.walks === "row") {
        shelf.turn(at)
        slide.v = slide.t + (shelf.slide.v - shelf.slide.t)
        slide.s = shelf.slide.s
      }
    } else if (!on && was && this.shelfInSight) {
      const at = shelf.find(this.queue[this.index]?.id ?? -1)
      this.walks = this.wayTo(at)
      if (this.walks === "row") shelf.turn(at)
    }
    this.now.t = on ? 1 : 0
    this.hover = null
    this.touch()
  }

  /** The songs of a page that stand above its list, or none. */
  setShelf(songs: ShelfSongs | null, at = 0): void {
    const arrives = this.land.t < 0.5
    // taken away without a word of what comes
    if (songs) this.coming = "covers"
    else if (this.coming === "covers") this.coming = "none"
    // nothing of another page is in sight any more: these covers do not turn in, they are there
    if (songs && this.land.v < 0.02) this.shelf.empty()
    if (songs) this.shelf.fill(songs, at)
    this.shelfWanted = !!songs?.length
    this.settle()
    if (!songs) this.walks = false
    this.sendCover(arrives)
    this.wake()
  }

  /** Remember where the covers in sight stand: the next page may want to fetch one from there. */
  private leaveWall(): void {
    this.left = { at: this.host.now(), boxes: new Map() }
    for (const e of this.sleeves) {
      const y = e.y - this.scroll
      if (e.tv && e.v > 0.3 && y + e.z > 0 && y < this.height) this.left.boxes.set(e.cover.id, { x: e.x + e.z / 2, y: y + e.z / 2, size: e.z })
    }
  }

  /** The front cover of a page that comes flies there from the wall it stood on, and back when the page goes. */
  private sendCover(arrives: boolean): void {
    const id = this.shelf.front?.id
    if (this.reduced || this.mode === "off" || this.now.t > 0.5 || id === undefined) return
    if (!arrives && this.land.t < 0.5) {
      const e = this.byId.get(id)
      if (e?.tv) this.flight = { id, x: 0, y: 0, size: 0 }
    } else if (arrives && this.land.t > 0.5) {
      const from = this.host.now() - this.left.at < 700 && this.left.boxes.get(id)
      if (!from) return
      this.flight = { id, ...from }
      this.shelf.showFront()
    }
  }

  setShelfPlace(place: ShelfPlace): void {
    // a room of one px is the place nobody has measured yet
    if (this.place.size <= 1 && !this.place.whole) this.stands = null
    this.place = place
    this.settle()
    this.wake()
  }

  /** Said when a page is asked for, before it is drawn. The ground and the sky are the same on every page: only what
   *  stands there comes and goes. */
  setGround(ground: Ground): void {
    this.coming = ground
    this.settle()
    this.wake()
  }

  /** In a low window a page has no room for covers: then it is a page without them. */
  private settle(): void {
    this.land.t = (this.shelfWanted || this.coming === "covers") && this.place.size >= 1 ? 1 : 0
    // they are out of the way before the next page's words are there
    this.land.r = this.land.t ? 0.4 : 0.26
  }

  /** Where the words under the current cover begin, in px from the top: the cover stands above them, and below
   *  whatever takes `above` px at the top. */
  setTitleTop(y: number, above = HEADROOM): void {
    if (y === this.titleAt && above === this.above) return
    this.titleAt = y
    this.above = above
    this.wake()
  }

  turnShelf(index: number): void {
    if (this.now.t > 0.5) return
    this.shelf.turn(index)
    this.touch()
  }

  private get shelfInSight(): boolean {
    return this.land.t > 0.5
  }

  /** The page's place, on its way to where it was last measured. */
  private get standsAt(): ShelfPlace {
    return this.stands ?? this.place
  }

  /** How the song page can be walked into when the page's list has its song at `at`. */
  private wayTo(at: number): "row" | "front" | false {
    if (at >= 0 && this.sameAround(at)) return "row"
    const front = this.shelf.front
    const { cover } = this.sleeveAt(this.index)
    const same = front && (front.id === cover.id || (front.heroUrl !== null && front.heroUrl === cover.heroUrl))
    return this.shelfInSight && same ? "front" : false
  }

  /** Around the current song the queue goes on as the page's list does. */
  private sameAround(at: number): boolean {
    for (let d = -1; d <= 3; d++) {
      const queued = this.queue[this.index + d]
      if (queued && this.shelf.idAt(at + d) !== queued.id) return false
    }
    return true
  }

  /** The current cover makes room at its right, or takes the middle again. */
  setAside(on: boolean): void {
    this.aside.t = on ? 1 : 0
    this.touch()
  }

  setPointer({ x, y, overWall, hover, tilt }: Pointer): void {
    this.cursor = [x, y]
    this.hoverIn = overWall
    const over = (hover !== null && this.byId.get(hover)) || null
    if (over !== this.hover) this.hoverAt = this.host.now()
    this.hover = over
    if (this.hover) this.tilt = tilt
    this.touch()
  }

  setPress(id: string | null): void {
    this.press = (id !== null && this.byId.get(id)) || null
    this.wake()
  }

  // ---------- life ----------

  /** Something may have changed: draw again. */
  wake(): void {
    if (this.disposed) return
    this.awake = this.host.now()
    if (!this.raf) {
      this.last = this.host.now()
      this.schedule()
    }
  }

  /** Somebody needs the picture now: no frame is left out. */
  redraw(): void {
    this.due = true
    this.wake()
  }

  /** The page scrolls over the sky, which gives way to it. */
  rolled(): void {
    this.rolledAt = this.host.now()
  }

  private get rolling(): boolean {
    return this.host.now() - this.rolledAt < 180
  }

  /** Someone is here: put the idle clock back. */
  touch(): void {
    this.idleAt = this.host.now()
    this.wake()
  }

  dispose(): void {
    this.disposed = true
    this.generation++
    if (this.raf) this.host.cancelFrame(this.raf)
    this.host.cancelLater(this.slow)
    this.raf = 0
    this.room.dispose()
    this.room = NO_ROOM
    this.waiting = []
  }

  private schedule(): void {
    this.raf = this.host.frame((now) => this.frame(now))
  }

  private makeRoom(count: number): void {
    this.room.dispose(true)
    this.capacity = count
    this.tiles = new Float32Array(count * 8)
    this.heroes.clear()
    this.sharp.clear()
    const options: RoomOptions = {
      allowSoftware: this.allowSoftware,
      onRestore: () => {
        this.floor.reset()
        this.heroes.clear()
        this.sharp.clear()
        this.loadAll()
        this.wake()
      },
    }
    try {
      this.room = this.host.createRoom(this.canvas, count, count, options) ?? NO_ROOM
    } catch (error) {
      console.warn("night: no 3D scene", error)
      this.room = NO_ROOM
    }
    // the new renderer starts with an empty floor
    for (let row = 0; row < ROWS; row++) this.room.floorRow(row, this.floor.row(row))
  }

  // ---------- pictures ----------

  private loadAll(): void {
    this.generation++
    this.loading = 0
    this.uploaded = []
    for (const e of this.sleeves) e.ready = false
    this.waiting = [...this.sleeves]
    this.loadMore()
  }

  private loadMore(): void {
    while (this.loading < 8 && this.waiting.length) void this.load(this.waiting.shift()!)
  }

  private async load(e: Sleeve): Promise<void> {
    const generation = this.generation
    this.loading++
    const url = e.cover.thumbUrl
    let thumb: HTMLCanvasElement | null = null
    let palette: Palette | null = null
    if (url) {
      try {
        const image = await this.host.loadCover(url)
        thumb = this.host.picture(144, image, e.cover)
        palette = this.host.palette(thumb)
        rememberPalette(url, Promise.resolve(palette))
      } catch {
        thumb = null // unreadable: a lettered sleeve
      }
    }
    if (generation !== this.generation) return
    this.loading--
    this.loadMore()
    // it may have left, or been given another picture, in the meantime
    if (this.byId.get(e.cover.id) !== e || e.cover.thumbUrl !== url) return
    thumb ??= this.host.picture(144, null, e.cover)
    // a lettered sleeve is no cover: its light is in the room, the controls stay Aurora's own
    const { lit, string } = PLACEHOLDER_PALETTE
    e.palette = palette ?? { ...this.host.palette(thumb), lit, string }
    e.shown = url
    const large = this.heroes.get(e.cover.id)
    if (large) large.tint = e.palette.c1
    if (this.gpu) {
      this.room.thumb(e.i, thumb)
      this.uploaded.push(e)
    } else e.ready = true
    this.wake()
  }

  /** Mipmaps are made for all layers at once, so not for every picture that arrives. Returns whether any waits. */
  private mip(): boolean {
    if (!this.uploaded.length) return false
    const now = this.host.now()
    if (this.loading && now - this.mippedAt < MIP_EVERY) return true
    this.mippedAt = now
    this.room.thumbsDone()
    for (const e of this.uploaded) e.ready = true
    this.uploaded = []
    this.stockFloor()
    return true
  }

  /** The layer kept for a cover; when none is left, the one longest out of use is given to it. */
  private layerFor(held: Map<string, HeroLayer>, most: number, key: string): HeroLayer {
    let n = held.size
    if (n >= most) {
      const [old, layer] = [...held].sort((a, b) => a[1].at - b[1].at)[0]
      held.delete(old)
      n = layer.n
    }
    const layer: HeroLayer = { n, ok: false, at: this.host.now(), tint: PLACEHOLDER_PALETTE.c1 }
    held.set(key, layer)
    return layer
  }

  /** The Now Playing layer of a cover, or -1 while its picture is on the way. */
  private hero(cover: SceneCover): number {
    const held = this.heroes.get(cover.id)
    if (held) {
      held.at = this.host.now()
      // its address is known now: the sleeve shows until the picture is here
      if (held.lettered && cover.heroUrl) void this.loadHero(cover, held)
      return held.ok ? held.n : -1
    }
    void this.loadHero(cover, this.layerFor(this.heroes, HERO_LAYERS, cover.id))
    return -1
  }

  /** The layer to draw a cover on the wall from: its small picture until the larger one is there. */
  private tileLayer(e: Sleeve, fetch: boolean): number {
    const url = e.cover.heroUrl
    const held = url && this.sharp.get(url)
    if (held) held.at = this.host.now()
    else if (url && fetch) void this.loadSharp(e.cover, url)
    return held && held.ok ? -1 - held.n : e.i
  }

  private async loadSharp(cover: SceneCover, url: string): Promise<void> {
    const layer = this.layerFor(this.sharp, SHARP_LAYERS, url)
    this.sharpComing++
    const image = await this.host.loadCover(url).catch(() => null)
    this.sharpComing--
    if (this.sharp.get(url) === layer && image) {
      this.room.sharp(layer.n, this.host.picture(SHARP_SIZE, image, cover))
      layer.fresh = this.sharpNew = true
    }
    this.wake()
  }

  private async loadHero(cover: SceneCover, layer: HeroLayer, tries = 0): Promise<void> {
    const url = cover.heroUrl
    layer.lettered = !url
    // always a turn later, even with nothing to load: this is asked for in the middle of a frame
    const image = await (url ? this.host.loadCover(url).catch(() => null) : null)
    // the layer may have gone to another cover in the meantime
    if (this.heroes.get(cover.id) !== layer || (!url && !layer.lettered)) return
    const picture = this.host.picture(440, image, cover)
    this.room.cover(layer.n, picture)
    layer.tint = (this.byId.get(cover.id)?.palette ?? this.host.palette(picture)).c1
    layer.ok = this.heroNew = true
    this.wake()
    const same = () => this.heroes.get(cover.id) === layer && cover.heroUrl === url
    if (url && !image && tries < 2) this.host.later(() => same() && void this.loadHero(cover, layer, tries + 1), AGAIN_MS)
  }

  /** Hand the floor the covers there are to lie on the ground. */
  private stockFloor(): void {
    if (!this.gpu) return
    const held = new Map<string, Sleeve>()
    for (const e of this.sleeves) if (e.ready && e.i < this.room.layers) held.set(e.shown ?? e.cover.id, e)
    // with none at all (every picture is loading again) what lies there stays
    if (!held.size) return
    // a lettered sleeve that lies there becomes the cover, once that is known
    let turned = false
    for (const [picture, e] of held) {
      const layer = e.shown ? this.floor.swap(e.cover.id, picture) : -1
      if (layer < 0) continue
      this.room.floorPicture(layer, e.i)
      turned = true
    }
    if (turned) this.room.floorDone()
    let there = [...this.wanted].filter((picture) => held.has(picture) || this.floor.has(picture))
    // a wall may leave no room for them: then what it holds lies on the ground
    if (there.length < Math.min(FLOOR_AT_LEAST, this.wanted.size || Infinity)) there = [...held.keys()]
    // while pictures are still arriving, wait for a fair mix: a row dealt from the first one or two keeps them for as
    // long as it is in sight
    const coming = this.loading > 0 || this.waiting.length > 0
    if (coming && there.length < Math.min(FLOOR_AT_LEAST, this.sleeves.length)) return
    const copies = this.floor.offer(there, this.floorSeen)
    for (const { picture, layer } of copies) this.room.floorPicture(layer, held.get(picture)!.i)
    if (copies.length) this.room.floorDone()
  }

  // ---------- the light ----------

  private sleeveAt(i: number): Sleeve {
    const song = this.queue[i]
    return (song && this.byId.get(song.coverId)) || this.nobody
  }

  /** With nothing to play, covers as large as in the song page light the sky as a song would. */
  private get showing(): Sleeve | undefined {
    return this.place.whole ? this.byId.get(this.shelf.front?.id ?? "") : undefined
  }

  /** The sky and the ground move on by themselves. */
  private get alive(): boolean {
    return this.playing || !!this.showing
  }

  /** where a song's light stands: on its cover, or by the player when the cover is off the wall */
  private spot(e: Sleeve): [number, number] {
    const on =
      e.tv > 0.5 && e.ty + e.tz > this.scroll + this.head - 30 && e.ty < this.scroll + this.height - 40
    return on ? [e.tx + e.tz / 2, e.ty + e.tz / 2] : [this.mini.x + 24, this.scroll + this.height - 52]
  }

  private ignite(): void {
    const song = this.queue[this.index]
    if (!song) return
    const e = this.sleeveAt(this.index)
    const a = this.keys[1]
    if (this.cueId !== song.id) {
      this.keys = [{ ...a }, { p: this.spot(e), c: e.palette.c1, i: 0 }]
      this.fade.v = 0
      this.fade.t = 1
      this.fade.s = 0
      this.cueId = song.id
    }
    this.slide.t = this.index
    if (this.mode !== "off" && this.mode !== "calm" && !this.reduced && this.look.pulse !== "off" && this.now.t < 0.5) {
      this.ring = 0
      this.ringP = this.spot(e)
    }
    this.wake()
  }

  private calmOf(song: SceneSong): Float32Array {
    let c = this.calms.get(song.id)
    if (!c) {
      c = calm(this.levels.get(song.id) ?? null, song.duration)
      this.calms.set(song.id, c)
    }
    return c
  }

  // ---------- one frame ----------

  private frame(now: number): void {
    this.raf = 0
    if (this.disposed) return
    const rolling = this.rolling
    if (now - this.askedAt < 200) this.late = !rolling ? 0 : now - this.askedAt > LATE ? this.late + 1 : this.late
    this.askedAt = now
    if (this.late >= 4) this.strainedAt = now
    // a browser puts the whole page together again for every new sky: where that makes a scrolling list late, the list
    // gets most of the frames
    const givesWay = rolling && now - this.strainedAt < 20_000
    if (!this.due && this.still && !this.tilesShown && this.now.v < 0.02 && givesWay && now - this.last < 62) {
      this.skipped = true
      this.schedule()
      return
    }
    const quiet = this.still && this.alive && this.now.v < 0.02 && this.host.now() - this.idleAt > 900
    // nothing is moving but the light and the ground: every other frame. Not fewer on a fast screen: beside everything
    // else that moves at its rate, sixty a second are seen as a stutter
    if (quiet && !this.due && !this.rested) {
      this.rested = this.skipped = true
      this.schedule()
      return
    }
    this.rested = false
    this.due = false
    const gap = (now - this.last) / 1000 || 0.016
    const dt = Math.min(0.05, gap)
    this.last = now
    if (!this.skipped && gap < 0.2 && (this.alive || !this.still)) this.pace(gap, now)
    this.skipped = false
    const off = this.mode === "off"
    const still = this.mode === "calm" || off || this.reduced
    const calmed = this.mode === "calm" || this.reduced
    const pos = this.position()
    const { alive } = this
    if (!alive && !still) this.t += Math.min(gap, 0.2) * 0.5
    if (alive) {
      this.t += dt * (off ? 0 : calmed ? 0.45 : 1)
      this.fly += dt * (still ? 0 : 26 + this.loud * 30)
    }
    this.listen(dt, pos, still)
    const idle = this.look.dim && this.playing && this.now.t < 0.5 && this.host.now() - this.idleAt > 4200 && !off
    let moving = this.advance(dt, idle)
    const current = this.sleeveAt(this.index)
    this.nobody.palette = this.showing?.palette ?? OWN_PALETTE
    const [count, coversMoving] = this.moveCovers(dt, current)
    this.tilesShown = count
    moving = coversMoving || moving
    moving = this.draw(dt, pos, current, count, still, idle, givesWay) || moving
    this.still = !moving

    if ((alive && !(off && !moving)) || moving || this.host.now() - this.awake < 400) this.schedule()
    else if (this.playing || !still) {
      this.host.cancelLater(this.slow)
      this.slow = this.host.later(() => {
        if (this.raf || this.disposed) return
        if (this.playing) this.last = this.host.now() - 16
        this.schedule()
      }, this.playing ? 250 : 50)
    }
  }

  /** A slow machine gets a smaller picture, not a slower one, and the full one again when it can. */
  private pace(gap: number, now: number): void {
    this.slowN = clamp(this.slowN + (gap * 1000 > LATE ? 1 : -1), 0, 45)
    if (this.slowN === 45 && this.q > 0.4) {
      if (this.q === 1 && this.smallerAt) this.patience = Math.min(this.patience * 4, 600_000)
      this.q = Math.round(this.q * 10 - 2) / 10
      this.slowN = 0
      this.smallerAt = now
    } else if (this.q < 1 && !this.slowN && now - this.smallerAt > this.patience) this.q = 1
  }

  private listen(dt: number, pos: number, still: boolean): void {
    const song = this.queue[this.index]
    const e = levelsAt((song && this.levels.get(song.id)) || null, pos, this.lv)
    const on = this.playing ? 1 : 0
    const at = (v: number, t: number, up: number, down: number) =>
      v + (t - v) * (1 - Math.exp(-dt / (t > v ? up : down)))
    this.bass = at(this.bass, still ? 0 : e[0] * e[0] * on, 0.03, 0.26)
    this.mid = at(this.mid, e[1] * on, 0.08, 0.3)
    this.treb = at(this.treb, e[2] * on, 0.03, 0.14)
    this.loud = at(this.loud, this.showing ? 0.5 : (still ? 0.5 : e[3]) * on, 0.9, 0.9)
  }

  /** Move every spring. Returns whether any is still moving. */
  private advance(dt: number, idle: boolean): boolean {
    const off = this.mode === "off"
    this.dark.t = idle ? 0.7 : 0
    this.power.t = this.alive ? 1 : 0
    this.house.t = this.playing ? 0.5 : 0.62
    this.show.t = off ? 0 : 1
    this.torch.t = this.hoverIn && !off && !idle ? 1 : 0
    const springs: Spring[] = [this.now, this.house, this.torch, this.dark, this.slide, this.fade, this.show, this.power, this.aside, this.land, this.rise]
    let moving = false
    for (const p of springs) {
      if ((this.reduced || off) && (p === this.now || p === this.slide || p === this.aside || p === this.land || p === this.rise)) {
        p.v = p.t
        p.s = 0
        continue
      }
      moving = step(p, dt) || moving
    }
    for (const { at } of this.gathered) step(at, dt)
    this.gathered = this.gathered.filter(({ at }) => !this.reduced && this.now.v > 0.015 && Math.abs(at.v) > 0.04)
    if (this.gathered.length) moving = true
    for (const [i, move] of this.moves) {
      const { off } = move
      if (move.wait && !this.reduced && this.now.v > 0.015) {
        // one whose picture is not here yet stays in the deck
        if (this.heroes.get(this.sleeveAt(i).cover.id)?.ok || move.wait > dt) move.wait = Math.max(1e-6, move.wait - dt)
        moving = true
        if (move.wait > 1e-6 || !this.heroes.get(this.sleeveAt(i).cover.id)?.ok) continue
      }
      if (!(this.reduced || off.v === 0)) moving = step(off, dt) || moving
      if (this.reduced || (!off.v && !off.s) || this.mode === "off") this.moves.delete(i)
    }
    return moving
  }

  /** Move the covers and write the tiles to draw. */
  private moveCovers(dt: number, current: Sleeve): [count: number, moving: boolean] {
    const snap = this.mode === "off" || this.reduced
    let n = 0
    let moving = false
    const top = this.scroll - 80
    const bottom = this.scroll + this.height + 80
    const large: Sleeve[] = []
    this.wallSeen = this.sleeves.reduce((most, e) => Math.max(most, clamp(e.v)), 0)
    // a whole wall goes as fast as a page changes; single covers leave one as softly as they came
    const gone = !this.sleeves.some((e) => e.tv)
    const show = glide(gone ? 20.5 : this.host.now() - this.wallCame < 400 ? 25 : 13.8, dt)
    const raise = glide(20.5, dt, 0.73)
    const draw = (e: Sleeve, glow: number, seed: number) => {
      if (e.z * Math.min(this.dpr || 1, 1.5) > 160) large.push(e)
      this.tiles.set([e.x, e.y, e.z, e.l, clamp(e.v), this.tileLayer(e, false), glow, seed], n++ * 8)
    }
    for (const e of this.sleeves) {
      const lift = this.press === e ? -0.35 : this.hover === e ? 1 : 0
      if (snap) {
        e.x = e.tx
        e.y = e.ty
        e.z = e.tz
        e.v = e.tv
        e.vx = e.vy = e.vz = e.vv = 0
      } else {
        if (e.tv) {
          const { a, b, c, d } = glide(e.k, dt)
          const x = e.x - e.tx
          const y = e.y - e.ty
          const z = e.z - e.tz
          e.x = e.tx + a * x + b * e.vx
          e.y = e.ty + a * y + b * e.vy
          e.z = e.tz + a * z + b * e.vz
          e.vx = c * x + d * e.vx
          e.vy = c * y + d * e.vy
          e.vz = c * z + d * e.vz
        }
        const v = e.v - e.tv
        const l = e.l - lift
        e.v = e.tv + show.a * v + show.b * e.vv
        e.vv = show.c * v + show.d * e.vv
        e.l = lift + raise.a * l + raise.b * e.vl
        e.vl = raise.c * l + raise.d * e.vl
      }
      if (
        (Math.abs(e.x - e.tx) + Math.abs(e.y - e.ty) + Math.abs(e.z - e.tz) > 0.2 && e.tv) ||
        Math.abs(e.v - e.tv) > 0.003 ||
        // a cover held up under a resting pointer is not moving
        (!snap && Math.abs(e.l - lift) + Math.abs(e.vl) > 0.003)
      ) {
        moving = true
      }
      if (e.v < 0.01 || !e.ready || e === this.hover || e === current || e.i >= this.room.layers || this.flying(e.cover)) continue
      if (e.y + e.z < top || e.y > bottom) continue
      draw(e, 0, ((e.i * 37) % 100) / 100)
    }
    // the current cover and the one under the pointer are drawn last, on top
    for (const e of new Set([current, this.hover])) {
      if (e && e.v > 0.01 && e.ready && e.i < this.room.layers && !this.flying(e.cover)) {
        const glow = e === current ? 0.35 + 0.65 * this.power.v : 0
        draw(e, glow, 0.5)
      }
    }
    // larger pictures are fetched for what someone stops at, not for all that passes by
    if (this.gpu && large.length <= SHARP_LAYERS && large.some((e) => e.cover.heroUrl && !this.sharp.has(e.cover.heroUrl))) {
      if (this.host.now() - this.scrolledAt < 120) moving = true
      else for (const e of large) this.tileLayer(e, true)
    }
    return [n, moving]
  }

  /** Where the song page's world is shown. Above a list it is the same world, smaller, with the front cover on the
   *  page's own ground; opening the song page only lets it grow to the size of the window. */
  private look3d(dt: number): View {
    const W = this.width
    const H = this.height
    const F = W * 0.97
    const from: [number, number] = [W / 2, H / 2 + ((Math.sin(TILT) * EYE - Math.cos(TILT) * FOOT) * F) / (FOOT * Math.sin(TILT) + EYE * Math.cos(TILT))]
    // on an upright phone the cover takes most of the width
    const size = Math.min(H * 0.43, W * (W < 600 && H > W ? 0.64 : 0.32))
    const { whole } = this.place
    // a low window has no room for covers, but the same ground; so has one that nobody has measured yet
    const low = { ...this.place, x: this.place.x || from[0], foot: H * 0.24, size: H * 0.18 }
    const place = whole ? { x: from[0], foot: Math.min(from[1], this.place.foot), size, whole } : this.place.size > 1 ? this.place : low
    const glide = this.reduced ? 1 : 1 - Math.exp(-dt / 0.14)
    if (!this.stands) {
      this.stands = { ...place }
      this.near = whole ? 0 : 1
    }
    const { stands } = this
    stands.left = place.left
    stands.x = lerp(stands.x, place.x, glide)
    stands.size = lerp(stands.size, place.size, glide)
    stands.foot = lerp(stands.foot, place.foot, glide)
    this.near = lerp(this.near, whole ? 0 : 1, glide)
    // in a low window the words need the room: the song page's world moves up, and is made smaller only if it must be
    const clear = Math.min(from[1], this.titleAt - TITLE_GAP)
    if (this.clear === null || this.now.v < 0.02) this.clear = clear
    this.clear = Math.abs(clear - this.clear) < 0.3 ? clear : lerp(this.clear, clear, glide)
    const fit = clamp((this.clear - this.above) / size, 0.2, 1)
    // the room for the words belongs to the song page alone: a wall of covers stays where it is
    const open = smooth(0, 1, this.now.v)
    const w = 1 - open
    const page = this.near * w
    const wall = { k: lerp(1, fit, open), to: [from[0], lerp(from[1], this.clear, open)] as [number, number] }
    const k = lerp(wall.k, stands.size / size, w)
    const to: [number, number] = [lerp(from[0], stands.x, w), lerp(wall.to[1], stands.foot, w)]
    const far = this.look.around ? { k: wall.k, to: wall.to } : { k, to }
    return { size, from, k, to, w: page, far, wall }
  }

  /** a cover on the ground, q places from the middle: its middle and size in the window */
  private spotAt(q: number, view: View, aside = 0): [x: number, y: number, size: number] {
    const W = this.width
    const F = W * 0.97
    const a = Math.abs(q)
    const z = FOOT * (1 + 0.42 * Math.pow(a, 0.9))
    const s = Math.sin(TILT)
    const c = Math.cos(TILT)
    const deep = z * s + EYE * c
    const x = W / 2 + (Math.sign(q) * W * 0.285 * Math.pow(a, a < 1 ? 1 : 0.55) * z) / deep - aside * W * 0.2
    const y = this.height / 2 - ((z * c - EYE * s) * F) / deep
    const size = ((view.size * FOOT) / deep) * (1 - 0.16 * Math.min(1, a))
    return [(x - view.from[0]) * view.k + view.to[0], (y - size / 2 - view.from[1]) * view.k + view.to[1], size * view.k]
  }

  /** the covers that stand on the ground: this song, what came before, what comes next */
  private standing(dt: number, own: number, still: boolean, view: View): { sprites: Sprite[]; queue: QueueSpot[]; moving: boolean } {
    const sprites: Sprite[] = []
    const queue: QueueSpot[] = []
    let moving = false
    const hands = this.hands
    this.hands = hands.filter((h) => h.held)
    if (own <= 0.015) return { sprites, queue, moving }
    const bar = this.mini
    const n = this.queue.length
    const loop = this.loop && n > 1
    const places: { d: number; i: number; off: number; dealt?: boolean }[] = []
    for (let d = AHEAD; d >= -BEHIND; d--) {
      const at = this.index + d
      if (!loop && (at < 0 || at >= n)) continue
      const i = ((at % n) + n) % n
      const move = this.moves.get(i)
      places.push({ d, i, off: move?.d === d ? move.off.v : 0, dealt: move?.d === d && move.wait !== undefined })
    }
    // those on their way to a place out of sight
    for (const [i, { d, off }] of this.moves) if (d < -BEHIND || d > AHEAD) places.push({ d, i, off: off.v })
    for (const { e, at } of this.gathered) {
      const layer = this.hero(e.cover)
      if (layer < 0 || e === this.nobody) continue
      const [x, y, s] = this.spotAt(at.v, view, this.aside.v)
      const alpha = own * (1 - smooth(4.2, 5.2, Math.abs(at.v))) * (1 - smooth(0, 0.42, this.aside.v))
      sprites.push(this.sprite(x, y, s * this.inDeck(at.v), alpha, 0, layer, e.palette.c1, still, own, depth(at.v, at.v) + 0.01))
    }
    for (const { d, i, off, dealt } of places) {
      const rest = this.index + d - this.slide.v
      const q = rest + off
      if (Math.abs(q) > 5.4) continue
      const e = this.sleeveAt(i)
      if (e === this.nobody) continue
      const layer = this.hero(e.cover)
      if (layer < 0) continue
      const a = Math.abs(q)
      const [sx, sy, spot] = this.spotAt(q, view, this.aside.v)
      const s = dealt ? spot * this.inDeck(q) : spot
      const rise =
        d === 0 || this.walks === "row" ? 1 : smooth(0.45 + Math.min(4, Math.abs(d)) * 0.07, 0.85 + Math.min(4, Math.abs(d)) * 0.035, own)
      let x = sx
      let y = sy
      let size = s
      let alpha = rise * (1 - smooth(4.2, 5.2, a))
      if (d === 0 && !this.walks) {
        const t = smooth(0, 0.82, own)
        x = lerp(bar.x + bar.width / 2, x, t)
        y = lerp(bar.y + bar.height / 2, y, t) - Math.sin(t * Math.PI) * 40
        size = lerp(bar.width, size, t)
        alpha = 1
      } else {
        y += (1 - rise) * s * 0.35
      }
      // only the song itself stands beside its words
      alpha *= 1 - smooth(0, 0.42, this.aside.v) * smooth(0.15, 0.7, a)
      const hand = hands.find((h) => h.i === i && h.d === d)
      let up = 0
      if (hand) {
        const goes = this.carry(hand, x, y, size, dt)
        moving = goes || moving
        if (goes && !hand.held) this.hands.push(hand)
        up = clamp(hand.up.v)
        ;[x, y, size, alpha] = [hand.x.v, hand.y.v, hand.size.v * (1 + IN_HAND * up), lerp(alpha, 1, up)]
      }
      const f = dealt ? 0 : 1 - Math.min(1, a)
      const cover = this.sprite(x, y, size, alpha, f, layer, e.palette.c1, still, this.walks === "row" || (d === 0 && this.walks) ? 1 : own, depth(q, rest))
      // off the ground, in the light and before all others
      sprites.push(up ? { ...cover, l: lerp(cover.l, 0.96, up), refl: cover.refl * (1 - up), z: lerp(cover.z, -1, up) } : cover)
      // behind the current cover it is nobody's to press
      queue.push({ index: i, away: Math.abs(d), x, y, size, alpha: dealt ? alpha * smooth(0.7, 1, a) : alpha, up })
    }
    sprites.sort((a, b) => b.z - a.z)
    return { sprites, queue: own > 0.9 ? queue : [], moving }
  }

  /** Behind the current cover a cover of the deck is as large as one beside it, and so out of sight. */
  private inDeck(q: number): number {
    return 0.84 / (1 - 0.16 * Math.min(1, Math.abs(q)))
  }

  /** Bring a cover on: in the hand it is where the hand is and as large as its place, let go it goes to that place.
   *  Returns whether it still moves. */
  private carry(hand: Hand, x: number, y: number, size: number, dt: number): boolean {
    if (!hand.held) [hand.x.t, hand.y.t] = [x, y]
    hand.size.t = size
    let moving = false
    for (const p of [hand.x, hand.y, hand.size, hand.up]) {
      if (this.reduced || this.mode === "off") Object.assign(p, { v: p.t, s: 0 })
      else moving = step(p, dt) || moving
    }
    return moving
  }

  /** One standing cover. `f` is 1 in the middle and 0 a place away, `up` how far it has come out. */
  private sprite(x: number, y: number, size: number, a: number, f: number, layer: number, tint: RGB, still: boolean, up: number, z: number): Sprite {
    return {
      x,
      y,
      s: size * (1 + f * this.bass * 0.012 * (still || !this.look.bass ? 0 : 1)),
      a,
      l: lerp(0.2 + this.loud * 0.16, 0.96, f),
      layer,
      refl: smooth(0.7, 1, up) * lerp(0.08, 0.2, f),
      glow: f * (0.75 + this.loud * 0.5 + this.bass * 0.5) * this.show.v * smooth(0.3, 1, up),
      tint,
      z,
    }
  }

  /** the page's own covers above its list */
  private shelved(own: number, still: boolean, view: View): { sprites: Sprite[]; shelf: QueueSpot[] } {
    const sprites: Sprite[] = []
    const shelf: QueueSpot[] = []
    const { flight } = this
    if (flight && Math.abs(this.land.t - this.land.v) < 0.004) this.flight = null
    const come = smooth(0.1, 0.95, this.land.v)
    const there = come * (this.walks === "row" ? Number(own <= 0.015) : 1 - smooth(0, 0.35, own))
    if (!flight && (there < 0.01 || view.to[1] <= 0)) return { sprites, shelf }
    for (const { song, cover, place, z, alpha } of this.shelf.covers()) {
      const layer = this.hero(cover)
      if (layer < 0) continue
      const a = Math.abs(place)
      let [x, y, size] = this.spotAt(place, view)
      // up from the ground where they stand, and back into it
      y += (1 - come) * size * 0.14
      let seen = there * alpha * (1 - smooth(4, 5, a))
      let wide = view.k
      const over = a < 0.5 && this.flying(cover)
      const tint = this.layerOf(cover).tint
      if (a < 0.5 && this.walks === "front" && own > 0.015) continue // the song page has it now
      if (over) {
        ;[x, y, size] = this.onTheWay()
        wide = size / view.size
        seen = 1
      }
      if (seen < 0.004) continue
      sprites.push({ ...this.sprite(x, y, size, seen, 1 - Math.min(1, a), layer, tint, still, 1, z), wide, over })
      if (seen > 0.5) shelf.push({ index: song, away: a, x, y, size, alpha: seen })
    }
    // a cover that changes is drawn over the one it was: the order of equals stays
    sprites.sort((a, b) => b.z - a.z)
    return { sprites, shelf }
  }

  /** Whether this cover is drawn on its way between the wall and the shelf. */
  private flying(cover: SceneCover): boolean {
    return this.flight?.id === cover.id && this.heroes.get(cover.id)?.ok === true
  }

  /** Where the flying cover is: on the wall when the shelf is gone, at the shelf's front when it is there. */
  private onTheWay(): [x: number, y: number, size: number] {
    const flight = this.flight!
    const e = this.byId.get(flight.id)
    // its place on the wall may have moved
    if (e?.tv) Object.assign(flight, { x: e.tx + e.tz / 2, y: e.ty - this.scroll + e.tz / 2, size: e.tz })
    const { x, foot, size } = this.standsAt
    const t = clamp(this.land.v)
    return [lerp(flight.x, x, t), lerp(flight.y, foot - size / 2, t) - Math.sin(t * Math.PI) * 14, lerp(flight.size, size, t)]
  }

  private layerOf(cover: SceneCover): HeroLayer {
    return this.heroes.get(cover.id)!
  }

  private glass(): GlassPane[] {
    const own = clamp(this.now.v)
    const out: GlassPane[] = []
    for (const g of this.glassBoxes) {
      if (!g.w) continue
      const a =
        g.key === "top"
          ? 1 - smooth(0, 0.3, own)
          : g.key === "back"
            ? smooth(0.45, 0.9, own)
            : 1
      if (a > 0.01) {
        out.push({ x: g.x, y: g.y, w: g.w, h: g.h, ...bend(g.r, { width: g.w, height: g.h }), frost: g.frost, a })
      }
    }
    return out
  }

  /** Light and camera, then one call to the renderer. Returns whether the light is still changing. */
  private draw(
    dt: number,
    pos: number,
    current: Sleeve,
    count: number,
    still: boolean,
    idle: boolean,
    givesWay: boolean,
  ): boolean {
    const W = this.width
    const H = this.height
    const own = clamp(this.now.v, 0, 1.02)
    const view = (this.view = this.look3d(dt))
    const [k0, k1] = this.keys
    const song = this.queue[this.index]
    const onWall = current.tv && current.v > 0.3
    const want = this.spot(current)
    const glide = 1 - Math.exp(-dt / 0.12)
    if (onWall && want[0] !== this.mini.x + 24) k1.p = [current.x + current.z / 2, current.y + current.z / 2]
    else k1.p = [lerp(k1.p[0], want[0], glide), lerp(k1.p[1], want[1], glide)]
    // the cover may have been read after its light was lit
    if (song) k1.c = current.palette.c1
    k1.i = song ? this.fade.v : 0
    k0.i = Math.max(0, 1 - this.fade.v) * (k0.c[0] + k0.c[1] + k0.c[2] ? 1 : 0)
    const tint = mix3(k0.i ? k0.c : k1.c, k1.c, clamp(this.fade.v))

    let moving = false
    const pulse = PULSES[this.look.pulse === "strong" ? "strong" : "soft"]
    const ease = 1 - Math.exp(-dt / 0.45)
    if (this.skyOf !== current.palette) {
      this.skyOf = current.palette
      this.sky = skyOver(current.palette)
      this.earth = landOf(this.sky)
    }
    this.pal = this.pal.map((c, i) => mix3(c, this.sky[i], ease))
    const apart = (c: RGB, i: number) => {
      const to = this.sky[i]
      return Math.abs(c[0] - to[0]) + Math.abs(c[1] - to[1]) + Math.abs(c[2] - to[2]) > 0.01
    }
    if (this.pal.some(apart)) moving = true
    if (this.ring >= 0) {
      this.ring += dt
      if (this.ring > pulse.life) this.ring = -1
      moving = true
    }
    const amp = (0.3 + this.loud * 0.34 + this.bass * 0.95) * lerp(0.35, 1, this.power.v) * this.show.v
    const dk = this.dark.v

    // The camera and its light: over the ground on every page (1). A wall is looked at from straight above (0) and lies
    // back into the ground as the song page opens
    const F = W * 0.97
    const O: [number, number] = [W / 2, this.scroll + H / 2]
    const from = (lit: number, { k, to }: View["far"], away = 0) => {
      const g = smooth(0.1, 0.8, lit)
      const lamp = (p: [number, number]) => [lerp(p[0], O[0], g) - (g * this.aside.v * W * 0.2 * FOOT) / F, lerp(p[1], O[1] - FOOT + 60, g)]
      return {
        uAmb: lerp(this.house.v, 0.13, dk) * lerp(1, 0.1, lit),
        uAur: Math.max(0, (lerp(0.42, 1.05, dk) * (1 - lit) + 0.62 * lit) * lerp(0.45, 1, this.power.v) * this.look.brightness * this.show.v),
        uTorch: this.torch.v * (1 - lit),
        uR: lerp(lerp(215, 330, dk), 760, lit),
        uKeyP: [...lamp(k0.p), ...lamp(k1.p)],
        uKeyI: [k0.i, k1.i].map((i) => i * amp * lerp(0.95, 0.72, lit)),
        uC: [0, -lit * 60 - away, lerp(F, EYE, smooth(0, 1, lit))],
        uTh: lit * TILT,
        uView: [k, to[0] - W / 2 - (view.from[0] - W / 2) * k, H / 2 - to[1] - (H / 2 - view.from[1]) * k],
      }
    }
    const lies = Math.max(own, 1 - this.rise.v)
    const fieldFade = this.look.floor ? 1 : 0
    for (const row of this.floor.turn(this.fly)) this.room.floorRow(row, this.floor.row(row))
    this.floorSeen = fieldFade > 0 && this.floor.filled

    // its large picture is fetched when a song starts, not when the page opens
    if (song && current !== this.nobody && this.gpu) this.hero(current.cover)
    // a cover someone rests on may be opened next: have it at full size by then
    if (this.gpu && this.hover && (this.press === this.hover || this.host.now() - this.hoverAt > 120)) this.hero(this.hover.cover)
    const { sprites, queue, moving: carried } = this.standing(dt, own, still, view)
    moving = carried || moving
    if (this.gpu && this.shelf.length && this.land.v > 0.02) moving = this.shelf.advance(dt, (c) => this.hero(c) >= 0, this.reduced || this.mode === "off") || moving
    const above = this.shelved(own, still, view)
    sprites.unshift(...above.sprites)
    {
      const c = song ? this.calmOf(song) : null
      // a new place in the song, or a new song, is taken up slowly: at once, the whole sky would flash
      const nearer = 1 - Math.exp(-dt / 0.7)
      for (let i = 0; i < 64; i++) {
        const heard = still || !c ? 0.55 : calmAt(c, pos + (i / 63 - 0.5) * 16)
        this.heard[i] = still ? heard : lerp(this.heard[i], heard, nearer)
        this.envWindow[i] = 255 * lerp(0.35, this.heard[i], this.power.v)
      }
    }
    const lum = lerp(0.35, 1, this.power.v) * this.show.v
    // how much of the window is a page: below its covers lies the land its list stands on
    const { around } = this.look
    const page = around ? 0 : view.w
    const { far } = view
    const at = this.standsAt
    const ground = (at.size * GROUND) / STANDS
    const shore = { x: at.left ?? 0, y: at.foot + ground, a: view.w }
    const level = H / 2 - (F * Math.cos(TILT)) / Math.sin(TILT)
    const hor = H - ((level - view.from[1]) * far.k + far.to[1])
    const hz = this.pal[0].map(
      (v, i) =>
        (v * 0.45 + this.pal[1][i] * 0.3 + this.pal[2][i] * 0.25) *
          (0.075 + 0.045 * this.loud) *
          lum *
          this.look.brightness *
          (1 - 0.5 * page) +
        0.006,
    )

    // a page on a phone is small, and its covers are looked at from close by
    const most = this.glassDpr ? this.dpr : 1.5
    const fine = Math.round(Math.min(this.dpr || 1, most) * this.q * 20) / 20
    this.room.size(W, H, fine, this.q < 0.8 ? fine : Math.max(fine, this.glassDpr))
    if (this.heroNew) {
      this.room.coversDone()
      this.heroNew = false
    }
    // one pass over all of them, so once for all that are on their way
    if (this.sharpNew && !this.sharpComing) {
      this.room.sharpDone()
      this.sharpNew = false
      for (const layer of this.sharp.values()) {
        if (layer.fresh) layer.ok = true
        layer.fresh = false
      }
      moving = true
    }
    // what gets its mipmaps now is drawn in the next frame
    if (this.mip()) moving = true
    this.room.draw({
      u: {
        uT: this.t,
        ...from(1, far),
        uBass: this.bass,
        uLoud: this.loud,
        uRing: this.ring,
        uPulse: [pulse.gain, pulse.width, pulse.decay],
        uCur: [this.cursor[0], this.cursor[1] + this.scroll],
        uRingP: this.ringP,
        uKeyC: [...k0.c, ...k1.c],
        uPal: this.pal.flat(),
        uHor: hz,
        uClear: around ? 1 : 0,
        uF: F,
        uO: O,
        uStars: 0.8,
        uSheer: around ? 1 : 0,
        uLean: around ? LEAN * view.w : 0,
        uPage: 0.95 * lerp(0.9, 1.1, this.loud) * this.show.v * this.look.brightness,
        uCap: 0.05 * this.look.brightness,
        uPageGround: page,
      },
      wall: from(lies, view.wall, LIES * lies),
      shore: [shore.y - ground * 0.45, shore.y, around ? 0 : shore.a],
      around,
      aurora: this.look.aurora,
      skyLight: 0.62 * lerp(0.45, 1, this.power.v) * this.look.brightness * this.show.v,
      list: [at.foot, shore.y, around ? view.w : 0, at.left ?? 0],
      land: this.earth.map((v) => (v / 255) ** 2.2) as RGB,
      // drawn seldom where a scrolling page needs the time
      sky: givesWay ? !(this.tickN++ & 7) : !this.playing || !(this.tickN++ & 1),
      env: this.envWindow,
      tiles: this.tiles,
      count,
      tilt: this.tilt,
      beat: still || !this.look.bass ? 0 : this.bass,
      wallFade: (1 - smooth(0.12, 0.62, own)) * smooth(0, 0.4, this.rise.v),
      fieldFade,
      floor: { at: [O[0] - (COLS * CELL) / 2, O[1] - NEAR], roll: this.fly },
      rim: [hor, lerp(0.62, 0.62 * Math.sqrt(view.k), page)],
      sprites,
      glass: this.glass(),
      lens: this.glassDpr ? PHONE_LENS : LENS,
      hor,
      head: this.head,
      bloom: lerp(0.26, 0.46, Math.max(dk * 0.7, 1 - 0.4 * page)) * this.show.v,
      // a wall's bright pictures do not glow
      thr: lerp(0.24, lerp(0.4, 0.24, dk * 0.55), this.wallSeen * (1 - own)),
      tint,
    })

    if (this.gpu) this.onPicture(this.canvas)
    this.onFrame({
      lifted: clamp(this.now.v, 0, 1.02),
      flying: this.now.v > 0.02,
      idle,
      key: rgb(current.palette.lit),
      sky: this.sky,
      queue,
      shelf: own < 0.1 ? above.shelf : [],
      land: rgbOf(this.earth),
      shore,
      aside: clamp(this.aside.v),
    })
    return moving
  }
}
