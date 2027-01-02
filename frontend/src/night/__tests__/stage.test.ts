import { beforeEach, describe, expect, it } from "vitest"
import type { Song } from "@/types"
import { Stage, useStage, type StageScene } from "../stage"
import type { Chrome, Held, SceneCover, SceneFrame, SceneSong, TargetBox } from "../scene"

const song = (id: number, album = `al${id}`) =>
  ({ id, title: `T${id}`, artist: "A", album, album_art_path: `${album}.jpg`, source: "local", duration: 100 }) as Song

function world() {
  const calls = {
    covers: [] as SceneCover[][],
    floor: [] as SceneCover[][],
    boxes: [] as TargetBox[][],
    chrome: [] as Chrome[],
    songs: [] as [SceneSong[], number][],
    levels: [] as number[],
    unfollowed: [] as number[],
    lifts: [] as boolean[],
    ground: [] as string[],
    held: [] as (Held | null)[],
  }
  const scene: StageScene = {
    gpu: true,
    setCovers: (c) => void calls.covers.push(c),
    setFloor: (c) => void calls.floor.push(c),
    setBoxes: (b) => void calls.boxes.push(b),
    setChrome: (c) => void calls.chrome.push(c),
    setSong: (q, i) => void calls.songs.push([q, i]),
    setLevels: (id) => void calls.levels.push(id),
    lift: (on) => void calls.lifts.push(on),
    setPlaying: () => {},
    setPosition: () => {},
    setScroll: () => {},
    setPointer: () => {},
    setPress: () => {},
    setShelf: (songs) => void calls.ground.push(songs ? "songs" : "no songs"),
    setGround: (ground) => void calls.ground.push(ground),
    setShelfPlace: () => {},
    setTitleTop: () => {},
    turnShelf: () => {},
    setAside: () => {},
    setHeld: (held) => void calls.held.push(held),
    // a place every 100 px, the current song at 0
    placeAt: (x) => Math.round(x / 100),
    layers: 600,
    stride: () => 100,
    push: () => {},
    unpush: () => {},
    setMode: () => {},
    setReducedMotion: () => {},
    setViewport: () => {},
    wake: () => {},
    touch: () => {},
    redraw: () => {},
    dispose: () => {},
  }
  const stage = new Stage({ position: () => 0, followLevels: (song, hear) => {
    queueMicrotask(() => hear(null))
    return () => void calls.unfollowed.push(song.id)
  } })
  return { stage, scene, calls }
}

const element = (x: number) =>
  ({ getBoundingClientRect: () => ({ x, y: 2, width: 3, height: 4 }) }) as unknown as Element

const settle = () => new Promise((resolve) => setTimeout(resolve))

beforeEach(() => useStage.setState({ lifted: false, flat: false, held: null }))

describe("Stage", () => {
  it("hands the scene the queue's covers and songs", () => {
    const w = world()
    w.stage.attach(w.scene)
    w.stage.setQueue([song(1), song(2), song(3, "al1")], 1)
    expect(w.calls.covers.at(-1)).toHaveLength(2)
    const [queue, index] = w.calls.songs.at(-1)!
    expect(index).toBe(1)
    expect(queue.map((s) => s.coverId === queue[0].coverId)).toEqual([true, false, true])
  })

  it("loads the pictures again only when the set of covers changes", () => {
    const w = world()
    w.stage.attach(w.scene)
    w.stage.setQueue([song(1), song(2)], 0)
    const loads = w.calls.covers.length
    w.stage.setQueue([song(2), song(1)], 1)
    w.stage.setQueue([song(2), song(1), song(3, "al1")], 0)
    expect(w.calls.covers).toHaveLength(loads)
    w.stage.setQueue([song(4)], 0)
    expect(w.calls.covers).toHaveLength(loads + 1)
  })

  it("remembers what it was told before the scene existed", () => {
    const w = world()
    w.stage.setQueue([song(1)], 0)
    w.stage.setMini(element(7))
    w.stage.lift(true)
    w.stage.attach(w.scene)
    expect(w.calls.covers.at(-1)).toHaveLength(1)
    expect(w.calls.songs.at(-1)![0]).toHaveLength(1)
    expect(w.calls.chrome.at(-1)!.mini.x).toBe(7)
    expect(w.calls.lifts.at(-1)).toBe(true)
  })

  it("says from the start whether there are 3D graphics, before anything is queued", () => {
    const w = world()
    w.stage.attach({ ...w.scene, gpu: false })
    expect(useStage.getState().flat).toBe(true)
  })

  it("asks for the levels of the current song and the next, once each", async () => {
    const w = world()
    w.stage.attach(w.scene)
    w.stage.setQueue([song(1), song(2), song(3)], 0)
    w.stage.setQueue([song(1), song(2), song(3)], 0)
    await settle()
    expect(w.calls.levels).toEqual([1, 2])
    w.stage.setQueue([song(1), song(2), song(3)], 1)
    await settle()
    expect(w.calls.levels).toEqual([1, 2, 3])
    expect(w.calls.unfollowed).toEqual([1])
    w.stage.detach()
    expect(w.calls.unfollowed).toEqual([1, 2, 3])
  })

  it("keeps a wall's boxes and the queue's covers together", () => {
    const w = world()
    w.stage.attach(w.scene)
    w.stage.setQueue([song(1)], 0)
    const wall: SceneCover = { id: "w", thumbUrl: null, heroUrl: null, letter: "W", hue: 1 }
    w.stage.setWall([wall], [{ id: "w", x: 0, y: 0, size: 10 }], 80)
    expect(w.calls.covers.at(-1)!.map((c) => c.id)).toContain("w")
    expect(w.calls.covers.at(-1)).toHaveLength(2)
    expect(w.calls.boxes.at(-1)).toHaveLength(1)
    expect(w.calls.chrome.at(-1)!.head).toBe(80)
    w.stage.clearWall()
    expect(w.calls.boxes.at(-1)).toEqual([])
    expect(w.calls.chrome.at(-1)!.head).toBe(0)
  })

  it("measures glass itself, and drops a pane that is taken away", () => {
    const w = world()
    w.stage.attach(w.scene)
    w.stage.setGlass("bar", element(5), { r: 38, frost: 3.5 })
    expect(w.calls.chrome.at(-1)!.glass).toEqual([{ key: "bar", x: 5, y: 2, w: 3, h: 4, r: 38, frost: 3.5 }])
    const drawn = w.calls.chrome.length
    w.stage.measure()
    expect(w.calls.chrome).toHaveLength(drawn)
    w.stage.setGlass("bar", null)
    expect(w.calls.chrome.at(-1)!.glass).toEqual([])
  })

  it("says when it is lifted, and passes frames to whoever listens", () => {
    const w = world()
    w.stage.attach(w.scene)
    w.stage.lift(true)
    expect(useStage.getState().lifted).toBe(true)
    const seen: SceneFrame[] = []
    const frame = { lifted: 1, flying: true, idle: false, key: "red", queue: [], shelf: [], sky: [], aside: 0, land: "", shore: { x: 0, y: 0, a: 0 } }
    const off = w.stage.onFrame((f) => seen.push(f))
    w.stage.emit(frame)
    off()
    w.stage.emit(frame)
    expect(seen).toHaveLength(1)
    // a late listener is given the last frame, so that a still page is right
    w.stage.onFrame((f) => seen.push(f))
    expect(seen).toHaveLength(2)
  })

  const shelf = { length: 1, id: () => 1, cover: () => ({ id: "c", thumbUrl: null, heroUrl: null, letter: "c", hue: 1 }) }

  it("drops the ground with the press that asks for a page without it", () => {
    const w = world()
    w.stage.attach(w.scene)
    w.stage.setShelf(shelf)
    w.calls.ground.length = 0
    w.stage.expect("none")
    expect(w.calls.ground).toEqual(["none", "no songs"])
  })

  it("keeps the covers from one page that has them to the next", () => {
    const w = world()
    w.stage.attach(w.scene)
    w.stage.setShelf(shelf)
    w.calls.ground.length = 0
    w.stage.expect("covers")
    w.stage.setShelf(null)
    expect(w.calls.ground).toEqual(["covers"])
    w.stage.setShelf(shelf)
    expect(w.calls.ground.at(-1)).toBe("songs")
  })

  it("lets covers go to a wall at once, and does not let a wall that was there take them back", () => {
    const w = world()
    w.stage.attach(w.scene)
    w.stage.setShelf(shelf)
    w.stage.setWall([], [], 80)
    expect(w.calls.ground.slice(-1)).toEqual(["wall"])
    w.stage.setShelf(null)
    expect(w.calls.ground.at(-1)).toBe("no songs")
    w.stage.expect("covers")
    w.calls.ground.length = 0
    w.stage.setWall([], [], 90)
    expect(w.calls.ground).toEqual([])
  })

  it("takes a wall's covers away with the press for a page without any, and keeps them away", () => {
    const w = world()
    w.stage.attach(w.scene)
    const boxes = [{ id: "w", x: 0, y: 0, size: 10 }]
    w.stage.setWall([], boxes, 80)
    w.stage.expect("none")
    expect(w.calls.boxes.at(-1)).toEqual([])
    // measured once more while the page is on its way out
    w.stage.setWall([], boxes, 80)
    expect(w.calls.boxes.at(-1)).toEqual([])
    // taken back before the page has gone
    w.stage.expect("wall")
    expect(w.calls.boxes.at(-1)).toEqual(boxes)
  })

  it("takes a wall's covers away with the press for a list too, also when more covers come meanwhile", () => {
    const w = world()
    w.stage.attach(w.scene)
    w.stage.setWall([], [{ id: "w", x: 0, y: 0, size: 10 }], 80)
    w.stage.expect("covers")
    expect(w.calls.boxes.at(-1)).toEqual([])
    w.stage.setLibrary([song(7), song(8)])
    expect(w.calls.boxes.at(-1)).toEqual([])
  })

  it("clears the page while a phone's library lies over it, and has it again after that", () => {
    const { stage, scene, calls } = world()
    stage.attach(scene)
    const songs = [{ id: 1, coverId: "a" }] as never
    stage.setShelf(songs)
    calls.ground.length = 0
    stage.setOver(true)
    expect(calls.ground).toEqual(["no songs", "none"])
    // more songs come to the page meanwhile: nobody sees it
    stage.setShelf(songs)
    expect(calls.ground).toHaveLength(2)
    stage.setOver(false)
    expect(calls.ground.slice(2)).toEqual(["covers", "songs"])
  })

  it("does not show the old page again when the library leads to another", () => {
    const { stage, scene, calls } = world()
    stage.attach(scene)
    stage.setShelf([{ id: 1, coverId: "a" }] as never)
    stage.setOver(true)
    calls.ground.length = 0
    stage.expect("covers")
    stage.setOver(false)
    expect(calls.ground).toEqual(["covers"])
  })

  it("lays the library's covers on the ground whatever is queued", () => {
    const w = world()
    w.stage.attach(w.scene)
    w.stage.setLibrary([song(1), song(2), song(3)])
    w.stage.setQueue([song(9)], 0)
    expect(w.calls.floor.at(-1)).toHaveLength(3)
  })

  it("lets go of songs that came for a page already on its way out to one without covers", () => {
    const w = world()
    w.stage.attach(w.scene)
    w.stage.expect("none")
    w.stage.setShelf(shelf)
    w.stage.setShelf(null)
    expect(w.calls.ground.slice(-2)).toEqual(["none", "no songs"])
  })

  it("holds the wall's covers and the queue's nearest, never more than 600", () => {
    const w = world()
    w.stage.attach(w.scene)
    w.stage.setQueue(Array.from({ length: 900 }, (_, i) => song(i + 1)), 400)
    const wall = Array.from({ length: 600 }, (_, i) => ({ id: `w${i}`, thumbUrl: "u", heroUrl: "u", letter: "a", hue: 1 }))
    w.stage.setWall(wall, [], 100, 600)
    const held = w.calls.covers.at(-1)!
    expect(held).toHaveLength(600)
    expect(held.slice(0, 10).map((c) => c.id)).toContain("album:A\u0000al401")
  })

  describe("a cover of the queue in the hand", () => {
    const songs = [1, 2, 3, 4, 5].map((id) => song(id))
    /** the song page with song 2 playing, its covers 100 px apart */
    const open = () => {
      const w = world()
      w.stage.attach(w.scene)
      w.stage.setQueue(songs, 1)
      const queue = songs.map((_, index) => ({ index, away: Math.abs(index - 1), x: (index - 1) * 100, y: 50, size: 80, alpha: 1 }))
      w.stage.emit({ queue } as unknown as SceneFrame)
      w.calls.songs.length = 0
      return w
    }
    const shown = (w: ReturnType<typeof open>) => {
      const [queue, index] = w.calls.songs.at(-1)!
      return [queue.map((s) => s.id), index]
    }

    it("shows the queue as it would be, and tells the way only when it is let go", () => {
      const w = open()
      expect(w.stage.take(2, 110, 60)).toBe(true)
      expect(w.calls.held.at(-1)).toEqual({ index: 2, place: 1, x: 100, y: 50, size: 80 })
      w.stage.carry(290, 40)
      expect(shown(w)).toEqual([[1, 2, 4, 5, 3], 1])
      // the pointer holds it where it took it
      expect(w.calls.held.at(-1)).toEqual({ index: 4, place: 3, x: 280, y: 30, size: 80 })
      const said = w.calls.songs.length
      w.stage.carry(300, 40)
      expect(w.calls.songs).toHaveLength(said)
      expect(w.stage.letGo()).toEqual({ from: 2, to: 4 })
      expect(w.calls.held.at(-1)).toBeNull()
      expect(useStage.getState().held).toBeNull()
      expect(w.stage.letGo()).toBeNull()
    })

    it("puts it back, also when the song page closes", () => {
      const w = open()
      for (const back of [() => w.stage.putBack(), () => w.stage.lift(false)]) {
        w.stage.take(0, -100, 50)
        w.stage.carry(200, 50)
        expect(shown(w)).toEqual([[2, 3, 1, 4, 5], 0])
        back()
        expect(shown(w)).toEqual([[1, 2, 3, 4, 5], 1])
        expect(w.calls.held.at(-1)).toBeNull()
        expect(w.stage.letGo()).toBeNull()
      }
    })

    it("does not take the current song, nor a second cover", () => {
      const w = open()
      expect(w.stage.take(1, 0, 50)).toBe(false)
      expect(w.stage.take(2, 100, 50)).toBe(true)
      expect(w.stage.take(3, 200, 50)).toBe(false)
    })

    it("works its place out anew when another song starts", () => {
      const w = open()
      w.stage.take(4, 300, 50)
      w.stage.carry(100, 50)
      expect(shown(w)).toEqual([[1, 2, 5, 3, 4], 1])
      w.stage.setQueue(songs, 2)
      // still right after the song that plays, which is another one now
      expect(shown(w)).toEqual([[1, 2, 3, 5, 4], 2])
      expect(w.calls.held.at(-1)).toMatchObject({ index: 3, place: 1, x: 100 })
      expect(w.stage.letGo()).toEqual({ from: 4, to: 3 })
    })

    it("follows its song when the queue changes, and lets go of one that starts or is gone", () => {
      const w = open()
      w.stage.take(3, 200, 50)
      w.stage.setQueue(songs.slice(1), 0)
      expect(useStage.getState().held).toEqual({ from: 2, to: 2 })
      w.stage.setQueue(songs.slice(1), 2)
      expect(useStage.getState().held).toBeNull()
      expect(w.calls.held.at(-1)).toBeNull()
      expect(shown(w)).toEqual([[2, 3, 4, 5], 2])
      w.stage.setQueue(songs, 1)
      w.stage.take(3, 200, 50)
      w.stage.setQueue([songs[0], songs[1]], 1)
      expect(w.stage.letGo()).toBeNull()
    })
  })
})
