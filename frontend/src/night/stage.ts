/* The app's one scene, as the rest of the app sees it. It remembers what it was told, so that callers need not care
   whether the canvas exists yet, and it never puts a frame into React state. */
import { create } from "zustand"
import type { Song } from "@/types"
import { coverId, distinct, MAX_COVERS, nearSongs, pickCovers } from "./covers"
import type { Levels } from "./levels"
import type { Chrome, GlassBox, Pointer, Scene, SceneCover, SceneFrame, SceneSong, TargetBox } from "./scene"

export type StageScene = Pick<
  Scene,
  | "gpu" | "setCovers" | "setBoxes" | "setViewport" | "setChrome" | "setScroll" | "setSong" | "setPlaying"
  | "setPosition" | "setLevels" | "setMode" | "setReducedMotion" | "lift" | "setVista" | "setAside" | "setPanel" | "setPointer" | "setPress"
  | "wake" | "touch" | "dispose"
>

export type GlassKey = GlassBox["key"]

interface StageState {
  /** Now Playing is open */
  lifted: boolean
  /** no 3D graphics: the page shows plain covers */
  flat: boolean
}

export const useStage = create<StageState>()(() => ({ lifted: false, flat: false }))

interface Wall {
  covers: SceneCover[]
  boxes: TargetBox[]
  head: number
  /** how many covers the wall may come to hold */
  expected: number
}

interface Pane {
  element: Element
  r: number
  frost: number
}

export interface StageOptions {
  /** the smooth playhead, asked every frame */
  position: () => number
  loadLevels: (songId: number) => Promise<Levels | null>
}

const NO_MINI = { x: 0, y: 0, width: 48, height: 48 }

export class Stage {
  private options: StageOptions
  private scene: StageScene | null = null
  private wall: Wall | null = null
  private queue: Song[] = []
  private index = 0
  private loop = false
  private picked: SceneCover[] = []
  /** which pictures the scene holds */
  private held = ""
  private asked = new Set<number>()
  private panes = new Map<GlassKey, Pane>()
  private mini: Element | null = null
  private ground: Element | null = null
  private chrome = ""
  private vista = false
  private listeners = new Set<(frame: SceneFrame) => void>()
  private last: SceneFrame | null = null
  private observer: ResizeObserver | null = null

  constructor(options: StageOptions) {
    this.options = options
  }

  get gpu(): boolean {
    return this.scene?.gpu ?? false
  }

  attach(scene: StageScene): void {
    this.scene = scene
    this.held = this.chrome = ""
    this.asked.clear()
    useStage.setState({ flat: !scene.gpu })
    scene.setPosition(this.options.position)
    this.feed()
    this.measure()
    scene.lift(useStage.getState().lifted)
    if (this.vista) scene.setVista(true, true)
  }

  detach(): void {
    this.scene = null
    this.last = null
  }

  setQueue(queue: Song[], index: number, loop = false): void {
    this.queue = queue
    this.index = index
    this.loop = loop
    this.feed()
  }

  setPlaying(playing: boolean): void {
    this.scene?.setPlaying(playing)
  }

  /** `covers` are those to hold, nearest first; only the ones with a box stand on the wall. */
  setWall(covers: SceneCover[], boxes: TargetBox[], head: number, expected = covers.length): void {
    this.wall = { covers, boxes, head, expected }
    this.pushCovers()
    this.scene?.setBoxes(boxes)
    this.measure()
  }

  clearWall(): void {
    this.wall = null
    this.scene?.setBoxes([])
    this.pushCovers()
    this.measure()
  }

  /** Covers are named differently now: look at them all again. */
  renamed(): void {
    this.feed()
  }

  setScroll(y: number): void {
    this.scene?.setScroll(y)
  }

  setPointer(pointer: Pointer): void {
    this.scene?.setPointer(pointer)
  }

  setPress(id: string | null): void {
    this.scene?.setPress(id)
  }

  setPanel(open: boolean): void {
    this.scene?.setPanel(open)
  }

  setVista(on: boolean): void {
    this.vista = on
    this.scene?.setVista(on)
  }

  setAside(on: boolean): void {
    this.scene?.setAside(on)
  }

  lift(on: boolean): void {
    useStage.setState({ lifted: on })
    this.scene?.lift(on)
  }

  /** Draw this element as a pane of glass; null takes it away. */
  setGlass(key: GlassKey, element: Element | null, shape: { r: number; frost: number } = { r: 0, frost: 0 }): void {
    const old = this.panes.get(key)
    if (old) this.observer?.unobserve(old.element)
    if (element) {
      this.panes.set(key, { element, ...shape })
      this.watch(element)
    } else {
      this.panes.delete(key)
    }
    this.measure()
  }

  /** The small cover in the player bar, from which Now Playing lifts. */
  setMini(element: Element | null): void {
    if (this.mini) this.observer?.unobserve(this.mini)
    this.mini = element
    if (element) this.watch(element)
    this.measure()
  }

  /** The player: its upper edge is the horizon. */
  setGround(element: Element | null): void {
    if (this.ground) this.observer?.unobserve(this.ground)
    this.ground = element
    if (element) this.watch(element)
    this.measure()
  }

  /** Read where the glass and the small cover are. The scene hears of it only if something moved. */
  measure(): void {
    if (!this.scene) return
    const glass = [...this.panes].map(([key, { element, r, frost }]) => {
      const box = element.getBoundingClientRect()
      return { key, x: box.x, y: box.y, w: box.width, h: box.height, r, frost }
    })
    const box = this.mini?.getBoundingClientRect()
    const mini = box ? { x: box.x, y: box.y, width: box.width, height: box.height } : NO_MINI
    const chrome: Chrome = { head: this.wall?.head ?? 0, mini, glass }
    if (this.ground) chrome.ground = window.innerHeight - this.ground.getBoundingClientRect().top
    const next = JSON.stringify(chrome)
    if (next === this.chrome) return
    this.chrome = next
    this.scene.setChrome(chrome)
  }

  onFrame(listener: (frame: SceneFrame) => void): () => void {
    this.listeners.add(listener)
    if (this.last) listener(this.last)
    return () => void this.listeners.delete(listener)
  }

  emit(frame: SceneFrame): void {
    this.last = frame
    for (const listener of this.listeners) listener(frame)
  }

  private watch(element: Element): void {
    if (typeof ResizeObserver === "undefined") return
    this.observer ??= new ResizeObserver(() => this.measure())
    this.observer.observe(element)
  }

  private feed(): void {
    this.pushCovers()
    const songs: SceneSong[] = this.queue.map((s) => ({ id: s.id, coverId: coverId(s), duration: s.duration ?? 0 }))
    this.scene?.setSong(songs, this.index, this.loop)
    this.askLevels()
  }

  /** The wall's covers and the queue's nearest, or without a wall the queue's: never more than 600. */
  private coversToHold(): SceneCover[] {
    if (!this.wall) return (this.picked = pickCovers(this.queue, this.index, this.picked, this.loop))
    const near = distinct(nearSongs(this.queue, this.index, this.loop), 0, MAX_COVERS)
    const wall = this.wall.covers
    const onWall = new Set(wall.map((c) => c.id))
    return [...near.filter((c) => !onWall.has(c.id)), ...wall].slice(0, MAX_COVERS)
  }

  private pushCovers(): void {
    if (!this.scene) return
    const covers = this.coversToHold()
    // a new address (another port, another picture) counts as a change; another order does not
    const held = covers.map((c) => `${c.id} ${c.thumbUrl}`).sort().join("\n")
    if (held === this.held) return
    this.held = held
    this.scene.setCovers(covers, this.wall?.expected)
    if (this.wall) this.scene.setBoxes(this.wall.boxes)
    // a bigger renderer is a new one, and it may not be granted
    useStage.setState({ flat: !this.scene.gpu })
  }

  private askLevels(): void {
    if (!this.scene || !this.queue.length) return
    const near = [this.queue[this.index], this.queue[(this.index + 1) % this.queue.length]]
    const ids = new Set(near.flatMap((s) => (s ? [s.id] : [])))
    for (const id of ids) {
      if (this.asked.has(id)) continue
      void this.options.loadLevels(id).then((levels) => this.scene?.setLevels(id, levels))
    }
    this.asked = ids
  }
}
