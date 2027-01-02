import type { Song } from "@/types"
import { coverId, toSceneCover } from "../covers"
import { Stage } from "../stage"
import { describe, expect, it } from "vitest"
import { rgb } from "../ink"
import { PLACEHOLDER_PALETTE } from "../palette"
import type { Room, RoomFrame } from "../room"
import { DEFAULT_LOOK, Scene, type SceneCover, type SceneFrame, type SceneHost } from "../scene"
import { wallLayout } from "../layout"
import { chooseWindow, type CoverWindow } from "../window"

const covers: SceneCover[] = Array.from({ length: 30 }, (_, i) => ({
  id: `c${i}`,
  thumbUrl: `t${i}`,
  heroUrl: `h${i}`,
  letter: "A",
  hue: i,
}))
const queue = covers.map((c, i) => ({ id: i + 1, coverId: c.id, duration: 200 }))

/** A browser whose clock only moves when the test says so. */
function world(gpu = true) {
  let clock = 1000
  let frames: ((now: number) => void)[] = []
  let timers: { id: number; at: number; run: () => void }[] = []
  let timerIds = 0
  const drawn: RoomFrame[] = []
  const seen: SceneFrame[] = []
  const heroLayers: number[] = []
  const sharpLayers: number[] = []
  const thumbs: number[] = []
  const loaded: string[] = []
  let disposed = 0
  const floorPictures: [number, number][] = []
  const floorRows: number[][] = []
  const capacities: number[] = []
  const scales: number[] = []
  let restore = () => {}
  const room: Room = {
    layers: 30,
    size: (_w, _h, d) => void scales.push(d),
    draw: (f) => void drawn.push({ ...f, sprites: [...f.sprites] }),
    thumb: (layer) => void thumbs.push(layer),
    thumbsDone: () => {},
    cover: (layer) => void heroLayers.push(layer),
    coversDone: () => {},
    sharp: (layer) => void sharpLayers.push(layer),
    sharpDone: () => {},
    floorPicture: (layer, from) => void floorPictures.push([layer, from]),
    floorDone: () => {},
    floorRow: (row, data) => void (floorRows[row] = Array.from(data)),
    dispose: () => void disposed++,
  }
  const host: SceneHost = {
    now: () => clock,
    frame: (callback) => frames.push(callback),
    cancelFrame: () => (frames = []),
    later: (run, ms) => {
      timers.push({ id: ++timerIds, at: clock + ms, run })
      return timerIds
    },
    cancelLater: (id) => (timers = timers.filter((t) => t.id !== id)),
    createRoom: (_canvas, count, _layers, options) => {
      restore = () => options?.onRestore?.()
      capacities.push(count)
      return gpu ? room : null
    },
    loadCover: async (url) => {
      loaded.push(url)
      return {} as CanvasImageSource
    },
    picture: () => ({}) as HTMLCanvasElement,
    palette: () => PLACEHOLDER_PALETTE,
  }
  const flush = () => new Promise((resolve) => setImmediate(resolve))
  /** run the browser for `seconds` at 60 Hz */
  const run = async (seconds: number, gap = 1000 / 60) => {
    for (let i = 0; i < (seconds * 1000) / gap; i++) {
      clock += gap
      const due = timers.filter((t) => t.at <= clock)
      timers = timers.filter((t) => t.at > clock)
      due.forEach((t) => t.run())
      const now = frames
      frames = []
      now.forEach((f) => f(clock))
      await flush()
    }
  }
  const scene = new Scene({} as HTMLCanvasElement, { covers, host, onFrame: (f) => seen.push(f) })
  const { boxes } = wallLayout(covers.length, 1440, 900, 190)
  scene.setViewport(1440, 900, 1)
  scene.setBoxes(boxes.map((b, i) => ({ ...b, id: covers[i].id })))
  scene.setPosition(() => 12)
  scene.setSong(queue, 0)
  return {
    scene,
    run,
    drawn,
    seen,
    heroLayers,
    sharpLayers,
    floorPictures,
    floorRows,
    thumbs,
    loaded,
    scales,
    host,
    pending: () => frames.length + timers.length,
    disposals: () => disposed,
    capacities,
    /** the graphics context went and came back: nothing made before is left */
    restoreContext: () => restore(),
    last: () => drawn[drawn.length - 1],
  }
}

describe("Scene", () => {
  it("asks again for a large cover that did not come, and not without end", async () => {
    const asked: string[] = []
    const w = world()
    let down = true
    w.host.loadCover = async (url) => {
      asked.push(url)
      if (down) throw new Error("no answer")
      return {} as CanvasImageSource
    }
    const times = () => asked.filter((url) => url === "h0").length
    await w.run(1)
    expect(times()).toBe(1)
    await w.run(30)
    expect(times()).toBe(3)
    down = false
    await w.run(20)
    expect(times()).toBe(3)
  })

  it("has the current song's colour for the controls after 200 things done in any order", async () => {
    const w = world()
    const lit = (url: string) => [1, (Number(url.slice(1)) % 10) / 10, (Number(url.slice(1)) % 7) / 7] as [number, number, number]
    const broken = new Set(["t3", "t11", "t19"])
    w.host.loadCover = async (url) => {
      if (broken.has(url)) throw new Error("no picture")
      return { url } as unknown as CanvasImageSource
    }
    w.host.picture = (_size, image) => ({ ...(image as object | null) }) as HTMLCanvasElement
    w.host.palette = (picture) => {
      const url = (picture as unknown as { url?: string }).url
      return url ? { ...PLACEHOLDER_PALETTE, lit: lit(url) } : PLACEHOLDER_PALETTE
    }
    let seed = 7
    const any = (n: number) => (seed = (seed * 48271) % 2147483647) % n
    let held = covers
    let list = queue
    let at = 0
    const boxes = wallLayout(covers.length, 1440, 900, 190).boxes.map((b, i) => ({ ...b, id: covers[i].id }))
    // from nothing, so that every cover is read by the stand-ins above
    w.scene.setCovers([])
    w.scene.setCovers(held)
    for (let i = 0; i < 200; i++) {
      const what = any(8)
      if (what === 0) at = (at + 1) % list.length
      else if (what === 1) at = (at + list.length - 1) % list.length
      else if (what === 2) {
        const from = any(queue.length)
        list = [...queue.slice(from), ...queue.slice(0, from)].slice(0, 1 + any(12))
        at = any(list.length)
      } else if (what === 3) w.scene.setBoxes(boxes)
      else if (what === 4) w.scene.setBoxes([])
      else if (what === 5) w.scene.lift(any(2) === 0)
      else if (what === 6) w.restoreContext()
      else {
        // covers leave and come back; those of the queue are always held
        const needed = new Set(list.map((s) => s.coverId))
        held = covers.filter((c) => needed.has(c.id) || any(2) === 0)
        w.scene.setCovers(held)
      }
      if (!list.every((s) => held.some((c) => c.id === s.coverId))) w.scene.setCovers((held = covers))
      w.scene.setSong(list, at)
      // often before the pictures are back
      await w.run(any(3) / 20)
    }
    await w.run(2)
    const url = `t${list[at].coverId.slice(1)}`
    expect(w.seen[w.seen.length - 1].key).toBe(rgb(broken.has(url) ? PLACEHOLDER_PALETTE.lit : lit(url)))
  })

  it("gives the controls a cover's colour, and Aurora's own without a cover and after stop", async () => {
    const w = world()
    const coloured = { ...PLACEHOLDER_PALETTE, lit: [1, 0.2, 0.1] as [number, number, number] }
    const own = rgb(PLACEHOLDER_PALETTE.lit)
    w.host.palette = () => coloured
    const key = () => w.seen[w.seen.length - 1].key
    w.scene.setCovers([{ ...covers[0], id: "read" }, { ...covers[1], id: "bare", thumbUrl: null }])
    w.scene.setSong([{ id: 101, coverId: "read", duration: 200 }, { id: 102, coverId: "bare", duration: 200 }], 0)
    await w.run(0.5)
    expect(key()).toBe(rgb(coloured.lit))
    w.scene.setSong([{ id: 101, coverId: "read", duration: 200 }, { id: 102, coverId: "bare", duration: 200 }], 1)
    await w.run(0.5)
    expect(key()).toBe(own)
    w.scene.setSong([], -1)
    await w.run(0.5)
    expect(key()).toBe(own)
  })

  it("gives the renderer room for the next 64, so that one more cover does not rebuild it", () => {
    const w = world()
    w.scene.setCovers([...covers, { ...covers[0], id: "one more" }])
    expect(w.capacities).toEqual([64])
    const many = Array.from({ length: 65 }, (_, i) => ({ ...covers[0], id: `m${i}` }))
    w.scene.setCovers(many)
    expect(w.capacities).toEqual([64, 128])
  })

  it("is given no more covers than the graphics can hold, the nearest first", () => {
    const w = world() // 30 layers
    const stage = new Stage({ position: () => 0, followLevels: () => () => {} })
    stage.attach(w.scene)
    const songs = Array.from({ length: 400 }, (_, i) => ({ id: i + 1, title: "T", artist: "A", album: `al${i}`, album_art_path: `al${i}.jpg`, source: "local", duration: 100 }) as Song)
    const held = () => (w.scene as unknown as { sleeves: { i: number; cover: SceneCover }[] }).sleeves
    for (const at of [0, 200]) {
      stage.setQueue(songs, at)
      stage.setWall(songs.map((s) => toSceneCover(s)), [], 0)
      expect(held()).toHaveLength(30)
      expect(held().every((e) => e.i < 30)).toBe(true)
      expect(held().map((e) => e.cover.id)).toContain(coverId(songs[at]))
    }
  })

  it("keeps the layer and the picture of a cover that stays, and reuses the layers of those that left", async () => {
    const w = world()
    await w.run(0.5)
    w.thumbs.length = w.loaded.length = 0
    const more = [30, 31].map((i) => ({ ...covers[0], id: `c${i}`, thumbUrl: `t${i}` }))
    w.scene.setCovers([...covers.slice(2), ...more])
    await w.run(0.5)
    expect(w.loaded.filter((u) => u.startsWith("t"))).toEqual(["t30", "t31"])
    expect(w.thumbs).toEqual([0, 1])
    expect(w.capacities).toEqual([64])
  })

  it("does not show a layer before its new picture is in it", async () => {
    const w = world()
    await w.run(0.5)
    const before = w.last().count
    w.host.loadCover = () => new Promise(() => {})
    w.scene.setCovers([...covers.slice(1), { ...covers[0], id: "slow", thumbUrl: "slow" }])
    const { boxes } = wallLayout(covers.length, 1440, 900, 190)
    w.scene.setBoxes(boxes.map((b, i) => ({ ...b, id: i < 29 ? covers[i + 1].id : "slow" })))
    await w.run(2)
    expect(w.last().count).toBe(before - 1)
  })

  it("makes room at once for as many covers as are coming", () => {
    const w = world()
    w.scene.setCovers(covers, 600)
    w.scene.setCovers(Array.from({ length: 500 }, (_, i) => ({ ...covers[0], id: `x${i}` })), 600)
    expect(w.capacities).toEqual([64, 640])
  })

  it("loads no picture twice while its cover stays held, scrolling through 3 000", async () => {
    const w = world()
    const count = 3000
    const all = Array.from({ length: count }, (_, i) => ({ ...covers[0], id: `w${i}`, thumbUrl: `w${i}` }))
    const byId = new Map(all.map((c) => [c.id, c]))
    const { boxes, height } = wallLayout(count, 1200, 900, 190)
    let window: CoverWindow = { held: [], seen: [] }
    let held = new Set<string>()
    for (let scroll = 0; scroll < height - 900; scroll += 2400) {
      window = chooseWindow({ ids: all.map((c) => c.id), boxes, scroll, height: 900, seen: window.seen, near: [] })
      const stay = window.held.filter((id) => held.has(id))
      w.loaded.length = 0
      w.scene.setCovers(window.held.map((id) => byId.get(id)!), 600)
      for (let i = 0; i < 4; i++) await w.run(0.05)
      expect(window.held.length).toBeLessThanOrEqual(600)
      expect(w.loaded.filter((u) => stay.includes(u))).toEqual([])
      held = new Set(window.held)
    }
    expect(w.capacities).toEqual([64, 640])
  })

  it("uploads every cover and draws a tile for each one on the wall", async () => {
    const w = world()
    await w.run(1)
    expect(new Set(w.thumbs).size).toBe(30)
    expect(w.last().count).toBe(30)
    expect(w.scene.gpu).toBe(true)
  })

  it("lets the sky drift slowly when paused and still", async () => {
    const w = world()
    await w.run(4)
    const before = w.drawn.length
    await w.run(2)
    expect(w.drawn.length - before).toBeGreaterThan(20)
    expect(w.drawn.length - before).toBeLessThanOrEqual(42)
  })

  it.each([
    ["the light show is calm", (w: ReturnType<typeof world>) => w.scene.setMode("calm")],
    ["the light show is off", (w: ReturnType<typeof world>) => w.scene.setMode("off")],
    ["less motion is wanted", (w: ReturnType<typeof world>) => w.scene.setReducedMotion(true)],
  ])("asks for no frames at all when paused and %s", async (_, still) => {
    const w = world()
    still(w)
    w.scene.setPointer({ x: 100, y: 300, overWall: true, hover: "c2", tilt: [0.1, 0.1] })
    await w.run(6)
    expect(w.pending()).toBe(0)
    const before = w.drawn.length
    await w.run(2)
    expect(w.drawn.length).toBe(before)
  })

  it("draws again when something happens", async () => {
    const w = world()
    await w.run(4)
    const before = w.drawn.length
    w.scene.setScroll(40)
    await w.run(0.1)
    expect(w.drawn.length).toBeGreaterThan(before)
  })

  it("draws half as often when only the light moves", async () => {
    const w = world()
    w.scene.setPlaying(true)
    await w.run(3)
    const before = w.drawn.length
    await w.run(1)
    expect(w.drawn.length - before).toBeGreaterThanOrEqual(29)
    expect(w.drawn.length - before).toBeLessThanOrEqual(31)
  })

  it("draws the light as evenly on a fast screen: every other picture, every one while someone moves", async () => {
    for (const hertz of [75, 120, 144, 240]) {
      const w = world()
      w.scene.setPlaying(true)
      await w.run(3)
      const before = w.drawn.length
      await w.run(1, 1000 / hertz)
      const light = w.drawn.length - before
      expect(Math.abs(light - hertz / 2), `${hertz} Hz`).toBeLessThanOrEqual(2)
      const skies = w.drawn.slice(before).filter((f) => f.sky).length
      expect(Math.abs(skies - hertz / 4), `${hertz} Hz`).toBeLessThanOrEqual(2)
      w.scene.touch()
      await w.run(0.8, 1000 / hertz)
      expect((w.drawn.length - before - light) / 0.8, `${hertz} Hz`).toBeGreaterThanOrEqual(hertz * 0.97)
    }
  })

  it("moves covers with every picture of a fast screen", async () => {
    const w = world()
    w.scene.setSong(queue, 10)
    w.scene.setPlaying(true)
    await w.run(3)
    const before = w.drawn.length
    w.scene.lift(true)
    await w.run(0.2, 1000 / 240)
    expect(w.drawn.length - before).toBeGreaterThanOrEqual(46)
  })

  it("drops to four frames a second when the light show is off", async () => {
    const w = world()
    w.scene.setMode("off")
    w.scene.setPlaying(true)
    await w.run(3)
    const before = w.drawn.length
    await w.run(2)
    expect(w.drawn.length - before).toBeGreaterThanOrEqual(5)
    expect(w.drawn.length - before).toBeLessThanOrEqual(9)
  })

  it("lifts into Now Playing with the queue standing around the current song", async () => {
    const w = world()
    w.scene.setSong(queue, 10)
    w.scene.lift(true)
    await w.run(3)
    const frame = w.seen[w.seen.length - 1]
    expect(frame.lifted).toBeCloseTo(1, 2)
    expect(frame.flying).toBe(true)
    expect(w.last().wallFade).toBe(0)
    expect(frame.queue.map((q) => q.index).sort((a, b) => a - b)).toEqual([5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15])
    const front = frame.queue.find((q) => q.index === 10)!
    expect(front.x).toBeCloseTo(720, 0)
  })

  it("takes a new place in the song up slowly: the sky does not flash", async () => {
    const w = world()
    let at = 10
    w.scene.setPosition(() => at)
    // quiet for a minute, then loud
    const data = Uint8Array.from({ length: 1200 * 3 }, (_, i) => (i < 600 * 3 ? 20 : 230))
    w.scene.setLevels(queue[0].id, { hz: 10, frames: 1200, data })
    w.scene.setPlaying(true)
    await w.run(4)
    const bright = () => w.last().env[32]
    const before = bright()
    at = 100
    await w.run(0.05)
    expect(bright() - before).toBeLessThan(40)
    await w.run(4)
    expect(bright() - before).toBeGreaterThan(80)
  })

  it("sends a soft, short pulse from a new song", async () => {
    const w = world()
    w.scene.setPlaying(true)
    await w.run(3)
    const from = w.drawn.length
    w.scene.setSong(queue, 1)
    await w.run(2)
    const ringing = w.drawn.slice(from).filter((f) => (f.u.uRing as number) >= 0)
    expect(ringing[0].u.uPulse).toEqual([0.4, 0.6, 4.5])
    expect(Math.max(...ringing.map((f) => f.u.uRing as number))).toBeLessThanOrEqual(0.9)
    expect(w.last().u.uRing).toBe(-1)
  })

  it("applies each setting of the look at once", async () => {
    const w = world()
    w.scene.setPlaying(true)
    await w.run(8)
    const usual = w.last()
    expect(usual.wall.uAmb).toBeLessThan(0.3) // dimmed: nobody is there
    w.scene.setLook({ ...DEFAULT_LOOK, brightness: 0.5, dim: false, bass: false })
    await w.run(8)
    expect(w.last().wall.uAmb).toBeGreaterThan(0.45)
    expect(w.last().beat).toBe(0)
    const bright = w.last().wall.uAur as number
    w.scene.setLook({ ...DEFAULT_LOOK, dim: false })
    await w.run(0.5)
    expect(w.last().wall.uAur as number).toBeCloseTo(bright * 2)

    w.scene.setLook({ ...DEFAULT_LOOK, pulse: "off" })
    w.scene.setSong(queue, 1)
    await w.run(0.2)
    expect(w.last().u.uRing).toBe(-1)
    w.scene.setLook({ ...DEFAULT_LOOK, pulse: "strong" })
    w.scene.setSong(queue, 2)
    await w.run(0.2)
    expect(w.last().u.uPulse).toEqual([1, 1, 2.6])

    w.scene.lift(true)
    await w.run(3)
    expect(w.last().fieldFade).toBe(1)
    w.scene.setLook({ ...DEFAULT_LOOK, floor: false })
    await w.run(0.5)
    expect(w.last().fieldFade).toBe(0)
  })

  it("does not deal the floor from the first few pictures while the rest are on the way", async () => {
    const w = world()
    w.host.loadCover = () => new Promise(() => {})
    await w.run(1)
    expect(w.thumbs.length).toBeGreaterThan(0)
    expect(w.floorRows.every((row) => row[4] === 0)).toBe(true)
  })

  it("never changes the covers of a floor row in sight, whatever the covers become", async () => {
    const w = world()
    w.scene.setPlaying(true)
    await w.run(1)
    w.scene.lift(true)
    await w.run(3)
    const before = w.floorRows.map((r) => r.join())
    const picturesBefore = w.floorPictures.length
    w.scene.setCovers(covers.slice(0, 3).concat({ ...covers[0], id: "new", thumbUrl: "new" }))
    await w.run(0.5)
    w.scene.setViewport(900, 700, 1)
    await w.run(0.5)
    // at most the rows that have gone round since are new
    const changed = w.floorRows.filter((r, i) => r.join() !== before[i]).length
    expect(changed).toBeLessThanOrEqual(2)
    // and only layers that no row uses take a new picture
    const used = new Set(before.flatMap((r) => r.split(",").map(Number).filter((_, i) => i % 8 === 5)))
    for (const [layer] of w.floorPictures.slice(picturesBefore)) expect(used.has(layer)).toBe(false)
  })

  it("carries the standing covers round both ends of the queue on repeat", async () => {
    const w = world()
    w.scene.setSong(queue, 0, true)
    w.scene.lift(true)
    await w.run(3)
    const at = () => w.seen[w.seen.length - 1].queue.map((q) => [q.index, q.away])
    // the two before the first song are the last two of the queue
    expect(at()).toContainEqual([29, 1])
    expect(at()).toContainEqual([28, 2])
    w.scene.setSong(queue, 29, true)
    const from = w.seen.length
    await w.run(3)
    // one step back, not twenty-nine forward: the last song comes in from the left, never from the right
    const came = w.seen.slice(from).map((f) => f.queue.find((q) => q.index === 29 && q.away === 0))
    expect(came[0]!.x).toBeLessThan(500)
    expect(came.every((q) => q!.x <= 721)).toBe(true)
    expect(at()).toContainEqual([0, 1])
  })

  it("has no standing cover past an end without repeat", async () => {
    const w = world()
    w.scene.lift(true)
    await w.run(3)
    expect(Math.max(...w.seen[w.seen.length - 1].queue.map((q) => q.index))).toBeLessThanOrEqual(5)
  })

  it("keeps up with four fast skips without running out of picture layers", async () => {
    const w = world()
    w.scene.setPlaying(true)
    w.scene.lift(true)
    await w.run(2)
    for (let i = 1; i <= 4; i++) {
      w.scene.setSong(queue, i)
      await w.run(0.08)
    }
    await w.run(3)
    expect(Math.max(...w.heroLayers)).toBeLessThan(12)
    const indices = w.seen[w.seen.length - 1].queue.map((q) => q.index).sort((a, b) => a - b)
    expect(indices).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9])
    expect(w.last().sprites[w.last().sprites.length - 1].x).toBeCloseTo(720, 0)
    for (const s of w.last().sprites) expect(Number.isFinite(s.x + s.y + s.s)).toBe(true)
  })

  it("lets the sky go over into what more of a song brings", async () => {
    const w = world()
    const levels = (first: number, coming: boolean) => ({ hz: 25, frames: 5000, data: new Uint8Array(15000).fill(first, 0, 1500).fill(250, 1500), coming })
    const env = () => [...w.last().env]
    const most = (a: number[], b: number[]) => Math.max(...a.map((v, i) => Math.abs(v - b[i])))
    w.scene.setPlaying(true)
    w.scene.setLevels(1, levels(250, true))
    await w.run(2)
    const before = env()
    w.scene.setLevels(1, levels(20, false))
    await w.run(0.05)
    expect(most(env(), before)).toBeLessThan(20)
    await w.run(3)
    expect(most(env(), before)).toBeGreaterThan(40)
  })

  it("shows a cover everywhere once its address is known", async () => {
    const w = world()
    const large: string[] = []
    w.host.picture = (size, image) => {
      if (size === 440) large.push((image as unknown as { url: string } | null)?.url ?? "letter")
      return {} as HTMLCanvasElement
    }
    w.host.loadCover = async (url) => ({ url }) as unknown as CanvasImageSource
    const lettered = covers.map((c, i) => (i === 3 ? { ...c, thumbUrl: null, heroUrl: null } : c))
    w.scene.setCovers(lettered)
    w.scene.setSong(queue, 3)
    w.scene.lift(true)
    await w.run(3)
    expect(large).toContain("letter")
    expect(large).not.toContain("h3")
    const layer = w.heroLayers[large.indexOf("letter")]
    const lying = w.floorPictures.filter(([, from]) => from === 3).length

    w.scene.setCovers(covers)
    w.scene.setSong(queue, 3)
    await w.run(1)
    expect(large.filter((url) => url === "h3")).toHaveLength(1)
    expect(w.heroLayers[large.indexOf("h3")]).toBe(layer)
    // and on the ground, in the layer its sleeve lay in
    const after = w.floorPictures.filter(([, from]) => from === 3)
    expect(after).toHaveLength(lying + 1)
    expect(after.at(-1)![0]).toBe(after.at(-2)![0])
  })

  it("keeps one frame loop when a lettered cover lifts", async () => {
    const w = world()
    w.scene.setCovers(covers.map((c, i) => (i === 3 ? { ...c, thumbUrl: null, heroUrl: null } : c)))
    w.scene.setSong(queue, 3)
    w.scene.lift(true)
    for (let i = 0; i < 120; i++) {
      await w.run(1 / 60)
      expect(w.pending()).toBeLessThanOrEqual(1)
    }
    // and only the slow drift of the sky is left
    await w.run(4)
    const before = w.drawn.length
    await w.run(1)
    expect(w.drawn.length - before).toBeLessThanOrEqual(21)
  })

  it("renders a smaller picture on a slow machine, down to a floor", async () => {
    const w = world()
    w.scene.setPlaying(true)
    w.scene.setScroll(1)
    await w.run(0.5)
    expect(w.scales[w.scales.length - 1]).toBe(1)
    w.scene.lift(true) // every frame is drawn in Now Playing
    await w.run(3, 30)
    expect(w.scales[w.scales.length - 1]).toBeLessThan(1)
    await w.run(8, 30)
    expect(w.scales[w.scales.length - 1]).toBeCloseTo(0.4)
  })

  it("has the full picture again once the machine can draw it, and tries less often where it cannot", async () => {
    const w = world()
    w.scene.setPlaying(true)
    w.scene.lift(true)
    await w.run(3, 30)
    expect(w.scales.at(-1)).toBeLessThan(1)
    await w.run(12)
    expect(w.scales.at(-1)).toBe(1)
    // slow whenever the picture is whole
    let back = 0
    for (let i = 0; i < 60; i++) {
      const was = w.scales.at(-1)
      await w.run(1, was === 1 ? 30 : 1000 / 60)
      if (was !== 1 && w.scales.at(-1) === 1) back++
    }
    expect(back).toBeLessThanOrEqual(2)
  })

  it("has its renderer even before the library has loaded", async () => {
    const w = world()
    const early = new Scene({} as HTMLCanvasElement, { covers: [], host: w.host })
    expect(early.gpu).toBe(true)
  })

  it("tells the page the colours of a new song once, not with every frame", async () => {
    const w = world()
    let read = 0
    w.host.palette = () => {
      const c: [number, number, number] = [read++ % 2, 0.5, 0.2]
      return { ...PLACEHOLDER_PALETTE, c1: c, pal: PLACEHOLDER_PALETTE.pal.map(() => c) }
    }
    w.scene.setCovers(covers.map((c) => ({ ...c, thumbUrl: `once-${c.id}` })))
    await w.run(3)
    w.seen.length = 0
    w.scene.setSong(queue, 1)
    await w.run(3)
    for (const part of ["key", "land"] as const) expect(new Set(w.seen.map((f) => f[part])).size, part).toBe(1)
  })

  it("still runs without WebGL", async () => {
    const w = world(false)
    w.scene.setPlaying(true)
    await w.run(1)
    expect(w.scene.gpu).toBe(false)
    expect(w.seen.length).toBeGreaterThan(0)
    expect(w.seen[w.seen.length - 1].key).toMatch(/^rgb\(/)
  })

  it("stops for good when disposed", async () => {
    const w = world()
    w.scene.setPlaying(true)
    await w.run(0.5)
    w.scene.dispose()
    w.scene.wake()
    expect(w.pending()).toBe(0)
    expect(w.disposals()).toBe(1)
  })

  describe("a song moved in the queue", () => {
    const AT = 10
    const moved = (from: number, to: number) => {
      const q = [...queue]
      q.splice(to, 0, ...q.splice(from, 1))
      return q
    }
    /** x of each drawn cover, by its picture */
    const xs = (f: RoomFrame) => new Map(f.sprites.map((s) => [s.layer, s.x]))
    const songPage = async () => {
      const w = world()
      w.scene.setSong(queue, AT)
      w.scene.lift(true)
      await w.run(3)
      return w
    }
    const listPage = async () => {
      const w = world()
      w.scene.setBoxes([])
      w.scene.setShelfPlace({ x: 900, foot: 260, size: 180 })
      w.scene.setShelf(shelf(queue), AT)
      await w.run(3)
      return w
    }
    const shelf = (songs: typeof queue) =>
      ({ length: songs.length, id: (i: number) => songs[i].id, cover: (i: number) => covers.find((c) => c.id === songs[i].coverId)! })
    const inFront = (f: RoomFrame) => f.sprites.reduce((a, b) => (b.z < a.z ? b : a)).layer
    /** the longest way any cover goes from one frame to the next */
    const stride = (frames: RoomFrame[]) =>
      Math.max(...frames.slice(1).map((f, i) => Math.max(...[...xs(f)].map(([layer, x]) => Math.abs(x - (xs(frames[i]).get(layer) ?? x))))))

    for (const [page, open, give] of [
      ["the song page", songPage, (w: ReturnType<typeof world>, q: typeof queue, at: number) => w.scene.setSong(q, at)],
      ["a list's covers", listPage, (w: ReturnType<typeof world>, q: typeof queue, at: number) => w.scene.setShelf(shelf(q), at)],
    ] as const) {
      it(`lets the covers change places on ${page}, the current one staying in front`, async () => {
        const w = await open()
        const was = xs(w.last())
        const front = inFront(w.last())
        const places = [...was].sort((a, b) => a[1] - b[1])
        const here = places.findIndex(([layer]) => layer === front)
        const [first, second] = [places[here + 1], places[here + 2]]
        w.drawn.length = 0
        give(w, moved(AT + 1, AT + 2), AT)
        await w.run(0.1)
        const halfway = xs(w.last()).get(first[0])!
        expect(halfway).toBeGreaterThan(first[1] + 5)
        expect(halfway).toBeLessThan(second[1] - 5)
        await w.run(0.4)
        expect(xs(w.last()).get(first[0])).toBeCloseTo(second[1], -1)
        expect(xs(w.last()).get(second[0])).toBeCloseTo(first[1], -1)
        expect(w.drawn.every((f) => inFront(f) === front && Math.abs(xs(f).get(front)! - was.get(front)!) < 1)).toBe(true)
      })

      it(`turns round halfway without a jump on ${page}`, async () => {
        const w = await open()
        const was = xs(w.last())
        w.drawn.length = 0
        give(w, moved(AT + 1, AT + 3), AT)
        await w.run(0.1)
        give(w, [...queue], AT)
        await w.run(0.6)
        for (const [layer, x] of was) expect(xs(w.last()).get(layer)).toBeCloseTo(x, -1)
        expect(stride(w.drawn)).toBeLessThan(90)
      })

      it(`keeps the current song in front when it is the one moved, on ${page}`, async () => {
        const w = await open()
        const front = inFront(w.last())
        const x = xs(w.last()).get(front)!
        w.drawn.length = 0
        give(w, moved(AT, AT + 2), AT + 2)
        await w.run(0.6)
        expect(w.drawn.every((f) => inFront(f) === front && Math.abs(xs(f).get(front)! - x) < 1)).toBe(true)
      })

      it(`has them simply there with reduced motion on ${page}`, async () => {
        const w = await open()
        w.scene.setReducedMotion(true)
        await w.run(0.5)
        w.drawn.length = 0
        give(w, moved(AT + 1, AT + 3), AT)
        await w.run(0.5)
        const end = xs(w.last())
        for (const [layer, x] of xs(w.drawn[0])) if (end.has(layer)) expect(x).toBeCloseTo(end.get(layer)!, 0)
      })
    }
  })

  describe("a queue put in another order", () => {
    const AT = 8
    const mixed = [queue[AT], ...queue.filter((_, i) => i !== AT).reverse()]

    it("gathers the others behind the current cover and deals them out again, while that one stays as it is", async () => {
      const w = world()
      w.scene.setSong(queue, AT)
      w.scene.lift(true)
      await w.run(3)
      const stood = w.last().sprites.at(-1)!
      w.drawn.length = 0
      w.scene.setSong(mixed, 0)
      await w.run(2)
      for (const { sprites } of w.drawn) {
        const front = sprites.at(-1)!
        expect([front.layer, Math.round(front.x), Math.round(front.s)]).toEqual([stood.layer, Math.round(stood.x), Math.round(stood.s)])
        // nobody beside it is ever lit as it is
        expect(sprites.slice(0, -1).every((s) => s.l < 0.6 && s.glow < 0.05)).toBe(true)
      }
      // no cover jumps
      const farthest = w.drawn.map(({ sprites }) => Math.max(...sprites.map((s) => Math.abs(s.x - stood.x))))
      expect(Math.min(...farthest)).toBeLessThan(farthest[0] * 0.6)
      for (let i = 1; i < w.drawn.length; i++) {
        const was = new Map(w.drawn[i - 1].sprites.map((s) => [s.layer, s.x]))
        for (const s of w.drawn[i].sprites) if (was.has(s.layer) && s.a > 0.3) expect(Math.abs(s.x - was.get(s.layer)!)).toBeLessThan(200)
      }
      // at rest: the new neighbours, on the right only, as the current song is the first
      expect(w.last().sprites.filter((s) => s.a > 0.5 && s.x < stood.x - 5)).toEqual([])
      expect(w.last().sprites.filter((s) => s.a > 0.5).length).toBeGreaterThan(3)
    })

    it("simply is in it where nothing may move, and on a page nobody sees it from", async () => {
      for (const quiet of [true, false]) {
        const w = world()
        w.scene.setReducedMotion(quiet)
        w.scene.setSong(queue, AT)
        w.scene.lift(quiet)
        await w.run(3)
        w.scene.setSong(mixed, 0)
        if (!quiet) w.scene.lift(true)
        await w.run(quiet ? 0.2 : 3)
        expect(w.last().sprites.at(-1)!.l).toBeGreaterThan(0.9)
        expect(w.last().sprites.filter((s) => s.a > 0.5).length).toBeGreaterThan(3)
      }
    })
  })

  describe("a finger on the song page", () => {
    const AT = 10
    const songPage = async () => {
      const w = world()
      w.scene.setSong(queue, AT)
      w.scene.lift(true)
      await w.run(3)
      return w
    }
    const x = (w: ReturnType<typeof world>, index: number) => w.seen[w.seen.length - 1].queue.find((q) => q.index === index)!.x

    it("has the covers under it, and they return when it lets go", async () => {
      const w = await songPage()
      const middle = x(w, AT)
      expect(w.scene.stride()).toBeCloseTo(x(w, AT + 1) - middle, 0)
      w.scene.push(1, 0)
      await w.run(0.1)
      expect(x(w, AT + 1)).toBeCloseTo(middle, 0)
      w.scene.unpush(0)
      await w.run(2)
      expect(x(w, AT)).toBeCloseTo(middle, 0)
    })

    it("leaves them where they are for the next song, which comes on from there", async () => {
      const w = await songPage()
      const middle = x(w, AT)
      w.scene.push(0.6, 0)
      await w.run(0.1)
      const there = x(w, AT + 1)
      w.scene.unpush(0)
      w.scene.setSong(queue, AT + 1)
      await w.run(1 / 60)
      expect(Math.abs(x(w, AT + 1) - there)).toBeLessThan(w.scene.stride() * 0.1)
      await w.run(2)
      expect(x(w, AT + 1)).toBeCloseTo(middle, 0)
    })

    it("pulls the page down a little, and it comes back", async () => {
      const w = await songPage()
      w.scene.push(0, 0.2)
      await w.run(0.1)
      expect(w.seen[w.seen.length - 1].lifted).toBeCloseTo(0.8, 2)
      w.scene.unpush(0)
      await w.run(2)
      expect(w.seen[w.seen.length - 1].lifted).toBeCloseTo(1, 2)
    })
  })

  describe("a cover of the queue in the hand", () => {
    const AT = 10
    const moved = (from: number, to: number) => {
      const q = [...queue]
      q.splice(to, 0, ...q.splice(from, 1))
      return q
    }
    const songPage = async (gpu = true) => {
      const w = world(gpu)
      w.scene.setSong(queue, AT)
      w.scene.lift(true)
      await w.run(3)
      return w
    }
    type World = ReturnType<typeof world>
    const spot = (f: SceneFrame, index: number) => f.queue.find((q) => q.index === index)!
    const now = (w: World, index: number) => spot(w.seen[w.seen.length - 1], index)
    /** the longest way the cover at `index` goes from one of these frames to the next */
    const stride = (frames: SceneFrame[], index: number) =>
      Math.max(...frames.slice(1).map((f, i) => Math.hypot(spot(f, index).x - spot(frames[i], index).x, spot(f, index).y - spot(frames[i], index).y)))

    for (const gpu of [true, false]) {
      it(`is where the hand is, a little larger, while the others make way${gpu ? "" : ", without 3D too"}`, async () => {
        const w = await songPage(gpu)
        const [first, second] = [now(w, AT + 1), now(w, AT + 2)]
        w.scene.setHeld({ index: AT + 1, place: 1, x: first.x, y: first.y, size: first.size })
        await w.run(1 / 60)
        // taken where it stood: nothing jumps
        expect(Math.hypot(now(w, AT + 1).x - first.x, now(w, AT + 1).y - first.y)).toBeLessThan(1)
        await w.run(0.5)
        expect(now(w, AT + 1).size).toBeCloseTo(first.size * 1.08, 0)
        // carried past the next one: that takes its place, on its way there after a tenth of a second
        w.scene.setSong(moved(AT + 1, AT + 2), AT)
        w.scene.setHeld({ index: AT + 2, place: 2, x: second.x + 10, y: 300, size: first.size })
        await w.run(0.1)
        expect(now(w, AT + 1).x).toBeLessThan(second.x - 5)
        expect(now(w, AT + 1).x).toBeGreaterThan(first.x + 5)
        expect(now(w, AT + 2)).toMatchObject({ x: second.x + 10, y: 300 })
        await w.run(0.6)
        expect(now(w, AT + 1).x).toBeCloseTo(first.x, 0)
        expect(now(w, AT + 2)).toMatchObject({ x: second.x + 10, y: 300 })
        if (!gpu) return
        // drawn last, over the current cover too
        const { sprites } = w.last()
        expect(sprites[sprites.length - 1]).toMatchObject({ x: second.x + 10, y: 300, refl: 0 })
      })
    }

    it("goes to its place from the hand when it is let go", async () => {
      const w = await songPage()
      const third = now(w, AT + 3)
      const { size } = now(w, AT + 1)
      w.scene.setSong(moved(AT + 1, AT + 3), AT)
      w.scene.setHeld({ index: AT + 3, place: 3, x: 700, y: 200, size })
      await w.run(0.5)
      const from = w.seen.length - 1
      w.scene.setHeld(null)
      // the player says the same a moment later
      w.scene.setSong(moved(AT + 1, AT + 3), AT)
      await w.run(1.5)
      expect(stride(w.seen.slice(from), AT + 3)).toBeLessThan(120)
      expect(now(w, AT + 3).x).toBeCloseTo(third.x, 0)
      expect(now(w, AT + 3).y).toBeCloseTo(third.y, 0)
      expect(now(w, AT + 3).size).toBeCloseTo(third.size, 0)
      expect(now(w, AT + 3).up).toBe(0)
    })

    it("returns with the others when it is put back, and can be taken again on the way", async () => {
      const w = await songPage()
      const stood = [1, 2, 3].map((d) => now(w, AT + d))
      w.scene.setSong(moved(AT + 1, AT + 3), AT)
      w.scene.setHeld({ index: AT + 3, place: 3, x: 1300, y: 200, size: stood[0].size })
      await w.run(0.5)
      w.scene.setSong([...queue], AT)
      w.scene.setHeld(null)
      await w.run(0.1)
      const way = now(w, AT + 1)
      expect(way.x).toBeGreaterThan(stood[0].x + 5)
      expect(way.x).toBeLessThan(1300)
      w.scene.setHeld({ index: AT + 1, place: 1, x: way.x, y: way.y, size: way.size })
      await w.run(1 / 60)
      // still as far up as it was
      expect(now(w, AT + 1).up).toBeCloseTo(way.up!, 2)
      expect(Math.abs(now(w, AT + 1).size - way.size)).toBeLessThan(10)
      expect(now(w, AT + 1).x).toBeCloseTo(way.x, 5)
      // and coming up again
      await w.run(0.05)
      expect(now(w, AT + 1).up).toBeGreaterThan(way.up! + 0.02)
      w.scene.setHeld(null)
      await w.run(1.5)
      stood.forEach((was, i) => expect(now(w, AT + 1 + i).x).toBeCloseTo(was.x, 0))
    })

    it("stays in the hand when the next song starts, and the others slide on without a jump", async () => {
      const w = await songPage()
      const { size } = now(w, AT + 3)
      const places = [1, 2].map((d) => now(w, AT + d).x)
      w.scene.setSong(moved(AT + 3, AT + 1), AT)
      w.scene.setHeld({ index: AT + 1, place: 1, x: 1100, y: 250, size })
      await w.run(0.05)
      const from = w.seen.length - 1
      // the song after the current one starts; the one in the hand would now stand right after that
      w.scene.setSong(moved(AT + 3, AT + 2), AT + 1)
      w.scene.setHeld({ index: AT + 2, place: 1, x: 1100, y: 250, size })
      await w.run(1.5)
      const after = w.seen.slice(from + 1)
      expect(after.every((f) => spot(f, AT + 2).x === 1100 && spot(f, AT + 2).y === 250)).toBe(true)
      // the queue behind it: what stood at AT + 2 is at AT + 3 again
      expect(stride(after, AT + 3)).toBeLessThan(60)
      expect(stride(after, AT + 1)).toBeLessThan(60)
      expect(Math.abs(spot(after[0], AT + 1).x - spot(w.seen[from], AT + 2).x)).toBeLessThan(60)
      expect(now(w, AT + 1).x).toBeCloseTo(720, 0)
      expect(now(w, AT + 3).x).toBeCloseTo(places[1], 0)
    })

    it("goes to the middle when its own song starts", async () => {
      const w = await songPage()
      const { size } = now(w, AT + 1)
      w.scene.setSong(moved(AT + 1, AT + 3), AT)
      w.scene.setHeld({ index: AT + 3, place: 3, x: 1300, y: 200, size })
      await w.run(0.3)
      const from = w.seen.length
      w.scene.setSong([...queue], AT + 1)
      w.scene.setHeld(null)
      await w.run(1.5)
      expect(spot(w.seen[from], AT + 1).x).toBeGreaterThan(1200)
      expect(stride(w.seen.slice(from), AT + 1)).toBeLessThan(120)
      expect(now(w, AT + 1)).toMatchObject({ away: 0, up: 0 })
      expect(now(w, AT + 1).x).toBeCloseTo(720, 0)
    })

    it("is simply there, held and let go, with reduced motion", async () => {
      const w = await songPage()
      w.scene.setReducedMotion(true)
      await w.run(0.2)
      const [first, second] = [now(w, AT + 1), now(w, AT + 2)]
      w.scene.setSong(moved(AT + 1, AT + 2), AT)
      w.scene.setHeld({ index: AT + 2, place: 2, x: 900, y: 300, size: first.size })
      await w.run(1 / 60)
      expect(now(w, AT + 2)).toMatchObject({ x: 900, y: 300, up: 1 })
      expect(now(w, AT + 1).x).toBeCloseTo(first.x, 0)
      w.scene.setHeld(null)
      await w.run(1 / 60)
      expect(now(w, AT + 2).x).toBeCloseTo(second.x, 0)
      expect(now(w, AT + 2).up).toBe(0)
    })

    it("finds the place that is nearest, never the current song's", async () => {
      const w = await songPage()
      for (const d of [-2, -1, 1, 2, 3]) expect(w.scene.placeAt(now(w, AT + d).x + 4)).toBe(d)
      expect(w.scene.placeAt(719)).toBe(-1)
      expect(w.scene.placeAt(721)).toBe(1)
      expect(w.scene.placeAt(-400)).toBe(-3)
      expect(w.scene.placeAt(4000)).toBe(3)
    })
  })

  describe("the covers above a list", () => {
    const PLACE = { x: 900, foot: 260, size: 180 }
    /** the page's list is the queue, unless another is given */
    const shelved = async (songs = queue, at = 0) => {
      const w = world()
      w.scene.setBoxes([])
      w.scene.setShelfPlace(PLACE)
      w.scene.setShelf({ length: songs.length, id: (i) => songs[i].id, cover: (i) => covers.find((c) => c.id === songs[i].coverId)! }, at)
      await w.run(3)
      return w
    }
    const front = (w: ReturnType<typeof world>) => w.last().sprites.reduce((a, b) => (b.z < a.z ? b : a))

    it("stand on the ground at the page's own place", async () => {
      const w = await shelved()
      const s = front(w)
      expect(s.x).toBeCloseTo(PLACE.x, 0)
      expect(s.y + s.s / 2).toBeCloseTo(PLACE.foot, 0)
      expect(s.s).toBeCloseTo(PLACE.size, -1)
      expect(w.seen.at(-1)!.shelf.length).toBeGreaterThan(2)
    })

    it("walk into the song page without a jump", async () => {
      const w = await shelved()
      w.drawn.length = 0
      w.scene.lift(true)
      await w.run(3)
      const fronts = w.drawn.map((f) => f.sprites.reduce((a, b) => (b.z < a.z ? b : a)))
      const steps = fronts.slice(1).map((s, i) => Math.hypot(s.x - fronts[i].x, s.y - fronts[i].y) + Math.abs(s.s - fronts[i].s))
      expect(Math.max(...steps)).toBeLessThan(40)
      // never fewer covers than there were, and none that fade in
      expect(Math.min(...w.drawn.map((f) => f.sprites.length))).toBeGreaterThanOrEqual(w.drawn[0].sprites.length)
      expect(fronts.every((s) => s.a > 0.99)).toBe(true)
      expect(fronts.at(-1)!.s).toBeGreaterThan(380)
    })

    it("stand above the title in the song page, however much room it takes", async () => {
      const w = await shelved()
      w.scene.lift(true)
      await w.run(3)
      const wide = front(w)
      const foot = wide.y + wide.s / 2
      w.scene.setTitleTop(foot + 50)
      await w.run(2)
      expect(front(w).y).toBeCloseTo(wide.y, 0)
      w.scene.setTitleTop(foot - 60)
      await w.run(2)
      const low = front(w)
      expect(low.y + low.s / 2).toBeLessThan(foot - 60)
      expect(low.s).toBeCloseTo(wide.s, 0)
      // no room left to move up: smaller, but whole
      w.scene.setTitleTop(300)
      await w.run(2)
      const least = front(w)
      expect(least.y + least.s / 2).toBeLessThan(300)
      expect(least.y - least.s / 2).toBeGreaterThan(0)
      expect(least.s).toBeLessThan(wide.s)
    })

    it("leave a wall where it is, in a low window and after the song page", async () => {
      const w = world()
      const view = () => (w.last().wall.uView as number[]).map((v) => Math.round(v * 100) / 100 + 0)
      await w.run(1)
      expect(view()).toEqual([1, 0, 0])
      w.scene.setTitleTop(300)
      await w.run(1)
      expect(view()).toEqual([1, 0, 0])
      w.scene.lift(true)
      await w.run(3)
      expect(view()).not.toEqual([1, 0, 0])
      w.scene.lift(false)
      await w.run(3)
      expect(view()).toEqual([1, 0, 0])
    })

    it("walk back to where they stood", async () => {
      const w = await shelved()
      w.scene.lift(true)
      await w.run(3)
      w.scene.lift(false)
      await w.run(3)
      expect(front(w).s).toBeCloseTo(PLACE.size, -1)
      expect(front(w).x).toBeCloseTo(PLACE.x, 0)
    })

    it("give way to the song that plays when it is not in the list", async () => {
      const other = queue.slice(5).map((s) => ({ ...s, id: s.id + 1000 }))
      const w = await shelved(other)
      w.scene.lift(true)
      await w.run(0.05)
      // the current cover rises from the player, as from any other page
      expect(w.last().sprites.some((s) => s.x < 200 && s.s < 80)).toBe(true)
      await w.run(3)
      expect(front(w).s).toBeGreaterThan(380)
    })

    it("a wall rises out of the ground and lies back into it, unless motion is reduced", async () => {
      const wallOf = () => wallLayout(covers.length, 1440, 900, 190).boxes.map((b, i) => ({ ...b, id: covers[i].id }))
      const w = world()
      const lean = () => w.last().wall.uTh as number
      await w.run(1)
      expect(lean()).toBe(0)
      const over = async (boxes: ReturnType<typeof wallOf>, seconds: number) => {
        w.drawn.length = 0
        w.scene.setBoxes(boxes)
        await w.run(seconds)
        return w.drawn.map((f) => f.wall.uTh as number)
      }
      const down = await over([], 2)
      const ground = w.last().u.uTh as number
      expect(down.every((v, i) => !i || v >= down[i - 1])).toBe(true)
      expect(lean()).toBeCloseTo(ground, 2)
      expect(w.last().wallFade).toBeLessThan(0.01)
      const up = await over(wallOf(), 2)
      expect(up[0]).toBeGreaterThan(0.9 * ground)
      expect(up.every((v, i) => !i || v <= up[i - 1])).toBe(true)
      expect([lean(), w.last().wallFade]).toEqual([0, 1])
      w.scene.setReducedMotion(true)
      expect(new Set((await over([], 1)).slice(1))).toEqual(new Set([ground]))
    })

    describe("coming from a wall", () => {
      const { boxes } = wallLayout(covers.length, 1440, 900, 190)
      const wallOf = () => boxes.map((b, i) => ({ ...b, id: covers[i].id }))
      const AT = 7
      const albums = { length: covers.length, id: (i: number) => -1 - i, cover: (i: number) => covers[i] }
      const layer = async (w: ReturnType<typeof world>) => {
        // resting on it loads its large picture
        w.scene.setPointer({ x: 0, y: 0, overWall: true, hover: covers[AT].id, tilt: [0, 0] })
        await w.run(0.4)
        w.scene.setPointer({ x: 0, y: 0, overWall: false, hover: null, tilt: [0, 0] })
        await w.run(0.2)
      }
      const open = (w: ReturnType<typeof world>) => {
        w.scene.setBoxes([])
        w.scene.setScroll(0)
        w.scene.setShelfPlace(PLACE)
        w.scene.setShelf(albums, AT)
      }
      /** the largest step between two frames, of the cover in front */
      const strides = (w: ReturnType<typeof world>) => {
        const fronts = w.drawn.filter((f) => f.sprites.length).map((f) => f.sprites.reduce((a, b) => (b.z < a.z ? b : a)))
        return Math.max(...fronts.slice(1).map((s, i) => Math.hypot(s.x - fronts[i].x, s.y - fronts[i].y) + Math.abs(s.s - fronts[i].s)))
      }

      it("the opened cover flies from its place there, and is never gone", async () => {
        const w = world()
        await layer(w)
        w.drawn.length = 0
        open(w)
        await w.run(0.02)
        const start = front(w)
        expect(Math.abs(start.x - boxes[AT].x - boxes[AT].size / 2)).toBeLessThan(30)
        expect(Math.abs(start.y - boxes[AT].y - boxes[AT].size / 2)).toBeLessThan(30)
        await w.run(3)
        expect(w.drawn.every((f) => f.sprites.some((s) => s.a > 0.99))).toBe(true)
        expect(strides(w)).toBeLessThan(60)
        expect(front(w).x).toBeCloseTo(PLACE.x, 0)
        expect(front(w).s).toBeCloseTo(PLACE.size, -1)
      })

      it("goes back to its place when the wall returns", async () => {
        const w = world()
        await layer(w)
        open(w)
        await w.run(3)
        w.drawn.length = 0
        w.scene.setBoxes(wallOf())
        w.scene.setShelf(null)
        await w.run(3)
        const last = w.drawn.filter((f) => f.sprites.length).at(-1)!.sprites.reduce((a, b) => (b.z < a.z ? b : a))
        expect(Math.abs(last.x - boxes[AT].x - boxes[AT].size / 2)).toBeLessThan(6)
        expect(Math.abs(last.s - boxes[AT].size)).toBeLessThan(6)
        // then it is a cover of the wall again
        expect(w.last().sprites).toEqual([])
        expect(w.last().count).toBe(covers.length)
      })

      it("nothing flies with reduced motion", async () => {
        const w = world()
        w.scene.setReducedMotion(true)
        await layer(w)
        open(w)
        await w.run(0.05)
        expect(front(w).x).toBeCloseTo(PLACE.x, 0)
      })

      it("an album whose song plays grows into the song page", async () => {
        const w = world()
        await layer(w)
        open(w)
        w.scene.setSong(queue, AT)
        await w.run(3)
        w.drawn.length = 0
        w.scene.lift(true)
        await w.run(3)
        expect(strides(w)).toBeLessThan(40)
        expect(front(w).s).toBeGreaterThan(380)
      })
    })

    it("fade where they stand for a page without them, and come up there again: the camera does not travel", async () => {
      const w = await shelved()
      const stood = front(w)
      const { rim, shore, fieldFade, u } = w.last()
      const room = [rim, shore, fieldFade, u.uTh, u.uView]
      for (const [ground, songs] of [["none", null], ["covers", queue]] as const) {
        w.drawn.length = 0
        w.scene.setGround(ground)
        w.scene.setShelf(songs && { length: songs.length, id: (i) => songs[i].id, cover: (i) => covers.find((c) => c.id === songs[i].coverId)! })
        await w.run(3)
        // one room: the sky, the horizon and the ground are the same on both pages
        for (const f of w.drawn) expect([f.rim, f.shore, f.fieldFade, f.u.uTh, f.u.uView]).toEqual(room)
        const fronts = w.drawn.flatMap((f) => (f.sprites.length ? [f.sprites.reduce((a, b) => (b.z < a.z ? b : a))] : []))
        expect(fronts.every((s) => Math.abs(s.x - stood.x) < 2 && Math.abs(s.y - stood.y) < stood.s * 0.15)).toBe(true)
      }
    })

    it("keep that sky behind them when the aurora goes on behind lists", async () => {
      const w = await shelved()
      const usual = w.last().rim[0]
      w.scene.setLook({ ...DEFAULT_LOOK, aurora: "silk", around: true })
      await w.run(1)
      expect(w.last()).toMatchObject({ around: true, aurora: "silk" })
      expect(w.last().u.uClear).toBe(1)
      // the horizon is lower, so that there is more sky, and still far above the player: the ground is seen under it
      const [low, tall] = w.last().rim
      expect(low).toBeLessThan(usual - 40)
      expect(low).toBeGreaterThan(900 * 0.25)
      expect((900 - low) / 900 / tall).toBeCloseTo(0.9, 0)
      // the song page has it where its covers stand
      w.scene.setSong(queue, 10)
      w.scene.lift(true)
      await w.run(3)
      expect(w.last().rim[0]).toBeGreaterThan(900 * 0.3)
      expect(w.last().rim[1]).toBeCloseTo(0.62)
    })

    it("stand on a ground that goes on to the bottom of the window, behind the player as above it", async () => {
      const w = await shelved()
      w.scene.setChrome({ head: 0, mini: { x: 0, y: 0, width: 48, height: 48 }, glass: [{ key: "bar", x: 20, y: 800, w: 1400, h: 80, r: 40, frost: 3 }] })
      await w.run(1)
      const [begins, whole, much] = w.last().shore
      expect(begins).toBeLessThan(whole)
      expect(whole).toBeLessThan(400)
      expect(much).toBe(1)
    })

    it("stand on a ground that rolls on while a song plays, and stands still with it", async () => {
      const w = await shelved()
      const rolled = async () => {
        const before = w.last().floor.roll
        await w.run(1)
        return w.last().floor.roll - before
      }
      expect(await rolled()).toBe(0)
      w.scene.setPlaying(true)
      expect(await rolled()).toBeGreaterThan(20)
      w.scene.setMode("calm")
      await w.run(0.1)
      expect(await rolled()).toBe(0)
    })

    it("go on in full while the page scrolls, and keep their sharpness", async () => {
      const w = await shelved()
      w.scene.setPlaying(true)
      await w.run(2)
      const before = w.drawn.length
      for (let i = 0; i < 80; i++) {
        w.scene.rolled()
        w.scene.touch()
        await w.run(0.1)
      }
      expect((w.drawn.length - before) / 8).toBeGreaterThanOrEqual(55)
      expect(w.scales.at(-1)).toBe(1)
    })

    it("give way to a page that scrolls late, and lose no sharpness by it", async () => {
      const w = await shelved()
      w.scene.setPlaying(true)
      await w.run(2)
      const scroll = async (tenths: number, ms: number) => {
        const before = w.drawn.length
        for (let i = 0; i < tenths; i++) {
          w.scene.rolled()
          w.scene.touch()
          await w.run(0.1, ms)
        }
        return (w.drawn.length - before) / (tenths / 10)
      }
      await scroll(5, 34)
      // what still moved comes to rest
      await scroll(30, 1000 / 60)
      expect(await scroll(70, 1000 / 60)).toBeLessThanOrEqual(18)
      expect(w.scales.at(-1)).toBe(1)
    })

    it("are drawn in the next frame when somebody waits for their picture, also while the page scrolls", async () => {
      const w = await shelved()
      await w.run(2)
      const frames = async (ask: boolean) => {
        let n = 0
        for (let i = 0; i < 6; i++) {
          w.scene.rolled()
          if (ask) w.scene.redraw()
          const before = w.drawn.length
          await w.run(1 / 60)
          n += w.drawn.length - before
        }
        return n
      }
      expect(await frames(false)).toBeLessThan(4)
      expect(await frames(true)).toBe(6)
    })

    it("leave when a low window has no room for them, and come back with it", async () => {
      const w = await shelved()
      w.drawn.length = 0
      w.scene.setShelfPlace({ ...PLACE, foot: -18, size: 0 })
      await w.run(3)
      expect(w.last().sprites).toEqual([])
      const sizes = w.drawn.map((f) => (f.u.uView as number[])[0])
      expect(Math.min(...sizes)).toBeGreaterThan(0.1)
      w.scene.setShelfPlace(PLACE)
      await w.run(3)
      expect(front(w).s).toBeCloseTo(PLACE.size, -1)
    })

    it("stand still with the light show off", async () => {
      const w = await shelved()
      w.scene.setMode("off")
      w.scene.turnShelf(2)
      await w.run(0.05)
      expect(front(w).x).toBeCloseTo(PLACE.x, 0)
    })
  })

  describe("a wall of large covers", () => {
    const layersOf = (f: RoomFrame) => Array.from({ length: f.count }, (_, i) => f.tiles[i * 8 + 5])
    const wall = (w: ReturnType<typeof world>, size: number) =>
      w.scene.setBoxes(covers.map((c, i) => ({ id: c.id, x: (i % 6) * (size + 20), y: Math.floor(i / 6) * (size + 20), size })))

    it("is drawn from larger pictures once they are there", async () => {
      const w = world()
      wall(w, 200)
      await w.run(3)
      expect(w.sharpLayers.length).toBeGreaterThan(20)
      expect(layersOf(w.last()).every((layer) => layer < 0)).toBe(true)
      expect(new Set(layersOf(w.last())).size).toBe(w.last().count)
    })

    it("does not fetch them while it is scrolled", async () => {
      const w = world()
      wall(w, 200)
      for (let y = 1; y < 60; y++) {
        w.scene.setScroll(y)
        await w.run(0.03)
      }
      expect(w.sharpLayers).toEqual([])
      await w.run(1)
      expect(w.sharpLayers.length).toBeGreaterThan(20)
    })

    it("keeps the small ones where they are enough", async () => {
      const w = world()
      wall(w, 120)
      await w.run(2)
      expect(w.sharpLayers).toEqual([])
      expect(layersOf(w.last()).every((layer) => layer >= 0)).toBe(true)
    })
  })
})
