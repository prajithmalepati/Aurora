/* The app's one scene, as the rest of the app sees it. It remembers what it was told, so that callers need not care
   whether the canvas exists yet, and it never puts a frame into React state. */
import { create } from "zustand"
import type { Song } from "@/types"
import { carried, indexAfter, landing, type Way } from "./carry"
import { coverId, coverLimit, distinct, MAX_COVERS, nearSongs, type CoverSong } from "./covers"
import type { Levels } from "./levels"
import type { ShelfSongs } from "./shelf"
import type { Chrome, GlassBox, Ground, Pointer, Scene, SceneCover, SceneFrame, SceneSong, ShelfPlace, TargetBox } from "./scene"

export type StageScene = Pick<
  Scene,
  | "gpu" | "setCovers" | "setFloor" | "setBoxes" | "setViewport" | "setChrome" | "setScroll" | "setSong" | "setPlaying"
  | "setPosition" | "setLevels" | "setMode" | "setReducedMotion" | "lift" | "setAside" | "setPointer" | "setPress"
  | "wake" | "redraw" | "touch" | "dispose" | "setShelf" | "setShelfPlace" | "setTitleTop" | "turnShelf" | "setGround"
  | "setHeld" | "placeAt" | "layers" | "stride" | "push" | "unpush"
>

export type GlassKey = GlassBox["key"]

interface StageState {
  /** Now Playing is open */
  lifted: boolean
  /** no 3D graphics: the page shows plain covers */
  flat: boolean
  /** a cover of the queue is in the hand: where its song stands, and where it goes if it is let go now */
  held: Way | null
}

export const useStage = create<StageState>()(() => ({ lifted: false, flat: false, held: null }))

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
  /** tells a song's levels, again whenever there is more of them; returns what ends it */
  followLevels: (song: Song, hear: (levels: Levels | null) => void) => () => void
}

/** ms a wall's covers are held after it has gone */
const WALL_GRACE = 500

const NO_MINI = { x: 0, y: 0, width: 48, height: 48 }

export class Stage {
  private options: StageOptions
  private scene: StageScene | null = null
  private wall: Wall | null = null
  private queue: Song[] = []
  private index = 0
  private loop = false
  /** the queue as the scene knows it */
  private songs: SceneSong[] = []
  /** the cover in the hand: its middle, how far that is from the pointer, its size, and the place it would stand in */
  private grip: { x: number; y: number; dx: number; dy: number; size: number; place: number } | null = null
  /** songs from all over the library, whose covers lie on the ground */
  private library: CoverSong[] = []
  /** which pictures the scene holds */
  private held = ""
  /** fewer than MAX_COVERS where the graphics cannot hold so many */
  private most = MAX_COVERS
  /** what ends the following of each song's levels */
  private followed = new Map<number, () => void>()
  private panes = new Map<GlassKey, Pane>()
  private mini: Element | null = null
  private chrome = ""
  private shelf: { songs: ShelfSongs; at: number } | null = null
  /** what the page that is here, or on its way, has below it */
  private coming: Ground = "wall"
  /** what was last said to come: a page on its way out may still find its songs */
  private said: Ground = "wall"
  private titleTop = Infinity
  private art: SceneCover[] = []
  private shelfPlace: ShelfPlace | null = null
  /** a phone's library lies over the page */
  private over = false
  /** the first start has the song page's own covers, on this line */
  private wholeFoot: number | null = null
  private wallLeaves: ReturnType<typeof setTimeout> | undefined
  private listeners = new Set<(frame: SceneFrame) => void>()
  private copies = new Set<(scene: HTMLCanvasElement) => void>()
  private last: SceneFrame | null = null
  private observer: ResizeObserver | null = null

  constructor(options: StageOptions) {
    this.options = options
  }

  /** The scene for what stands on a page: nobody while something lies over the page. */
  private get page(): StageScene | null {
    return this.over ? null : this.scene
  }

  get gpu(): boolean {
    return this.scene?.gpu ?? false
  }

  attach(scene: StageScene): void {
    this.scene = scene
    this.held = this.chrome = ""
    this.most = MAX_COVERS
    this.unfollow()
    useStage.setState({ flat: !scene.gpu })
    scene.setPosition(this.options.position)
    this.feed()
    this.measure()
    scene.lift(useStage.getState().lifted)
    this.pushPlace()
    scene.setTitleTop(this.titleTop)
    this.page?.setGround(this.coming)
    if (this.shelf) this.page?.setShelf(this.shelf.songs, this.shelf.at)
  }

  detach(): void {
    this.putBack()
    this.unfollow()
    this.scene = null
    this.last = null
  }

  setQueue(queue: Song[], index: number, loop = false): void {
    const { held } = useStage.getState()
    const id = held && this.queue[held.from].id
    this.queue = queue
    this.index = index
    this.loop = loop
    if (held) {
      // the song in the hand may have another index now; when it is the one that plays, or gone, nothing is moved
      const from = queue[held.from]?.id === id ? held.from : queue.findIndex((s) => s.id === id)
      if (from < 0 || from === index) this.release()
      else this.hold(from)
    }
    this.feed()
    if (held) this.showHeld()
  }

  /** Take the cover of a song in the queue into the hand, with the pointer at x, y. Returns whether it could be. */
  take(from: number, x: number, y: number): boolean {
    const spot = this.last?.queue.filter((q) => q.index === from).sort((a, b) => a.away - b.away)[0]
    if (!spot || from === this.index || useStage.getState().held) return false
    this.grip = { x: spot.x, y: spot.y, dx: spot.x - x, dy: spot.y - y, size: spot.size, place: 0 }
    this.hold(from)
    this.pushSongs()
    this.showHeld()
    return true
  }

  /** Carry it on. The others stand as they would with it let go here; the player hears of it only when it is. */
  carry(x: number, y: number): void {
    const { held } = useStage.getState()
    if (!held || !this.grip) return
    this.grip.x = x + this.grip.dx
    this.grip.y = y + this.grip.dy
    this.hold(held.from)
    if (useStage.getState().held !== held) this.pushSongs()
    this.showHeld()
  }

  /** Let it go. Returns the way its song goes in the queue, for the player to be told. */
  letGo(): Way | null {
    const held = this.release()
    if (held) this.showHeld()
    return held
  }

  /** Let it go, and it returns to where it was. */
  putBack(): void {
    if (!this.release()) return
    this.pushSongs()
    this.showHeld()
  }

  /** Work out where the song at `from` goes when its cover is let go where it is. */
  private hold(from: number): void {
    const grip = this.grip!
    const { held } = useStage.getState()
    const { to, place } = landing(this.queue.length, this.index, from, this.scene?.placeAt(grip.x) ?? 1, this.loop)
    grip.place = place
    if (held?.from !== from || held.to !== to) useStage.setState({ held: { from, to } })
  }

  private release(): Way | null {
    const { held } = useStage.getState()
    this.grip = null
    if (held) useStage.setState({ held: null })
    return held
  }

  private showHeld(): void {
    const { held } = useStage.getState()
    if (!held || !this.grip) return this.scene?.setHeld(null)
    const { x, y, size, place } = this.grip
    this.scene?.setHeld({ index: held.to, place, x, y, size })
  }

  stride(): number {
    return this.scene?.stride() ?? 0
  }

  push(along: number, down: number): void {
    this.scene?.push(along, down)
  }

  unpush(speed: number): void {
    this.scene?.unpush(speed)
  }

  setPlaying(playing: boolean): void {
    this.scene?.setPlaying(playing)
  }

  /** `covers` are those to hold, nearest first; only the ones with a box stand on the wall. */
  setWall(covers: SceneCover[], boxes: TargetBox[], head: number, expected = covers.length): void {
    // one that was here already may be measured again while the next page is on its way: that says nothing
    const arrives = !this.wall
    if (arrives) this.page?.setGround((this.coming = "wall"))
    this.wall = { covers, boxes, head, expected }
    clearTimeout(this.wallLeaves)
    this.pushCovers()
    this.page?.setBoxes(this.standingBoxes(boxes))
    // the page before it had covers of its own: nobody else will take them over
    if (arrives && !this.shelf) this.dropShelf()
    this.measure()
  }

  /** A wall that is on its way out stays out. */
  private standingBoxes(boxes: TargetBox[]): TargetBox[] {
    return this.coming === "wall" ? boxes : []
  }

  clearWall(): void {
    this.wall = null
    this.page?.setBoxes([])
    // its covers are held until they have faded out
    this.wallLeaves = setTimeout(() => this.pushCovers(), WALL_GRACE)
    this.measure()
  }

  /** Some songs of the library, whose covers lie on the ground of every page whatever is queued. */
  setLibrary(songs: CoverSong[]): void {
    this.library = songs
    this.pushCovers()
  }

  /** What lies there while the library has no covers. */
  setArt(covers: SceneCover[]): void {
    this.art = covers
    this.pushCovers()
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

  setAside(on: boolean): void {
    this.scene?.setAside(on)
  }

  lift(on: boolean): void {
    if (!on) this.putBack()
    useStage.setState({ lifted: on })
    this.scene?.lift(on)
  }

  /** Which kind of page comes: said by the press that asks for it, and by a page that turns out to have no covers.
   *  Covers stay only for another page that has some; a wall's leave with the press, together with its page. */
  expect(ground: Ground): void {
    this.said = this.coming = ground
    // out of sight, the old page's covers have nobody to turn to the new ones
    if (this.over) this.shelf = null
    this.page?.setGround(ground)
    if (this.wall) this.page?.setBoxes(this.standingBoxes(this.wall.boxes))
    if (ground !== "covers") this.dropShelf()
  }

  /** What stands on the page goes while a phone's library lies over it, and comes back when that goes. */
  setOver(on: boolean): void {
    if (on === this.over) return
    if (on) {
      this.page?.setBoxes([])
      this.page?.setShelf(null)
      this.page?.setGround("none")
      this.over = true
      return
    }
    this.over = false
    this.page?.setGround(this.coming)
    if (this.wall) this.page?.setBoxes(this.standingBoxes(this.wall.boxes))
    if (this.shelf) this.page?.setShelf(this.shelf.songs, this.shelf.at)
  }

  /** The songs of a page, whose covers stand above its list; null when the page goes. */
  setShelf(songs: ShelfSongs | null, at = 0): void {
    if (!songs) {
      this.shelf = null
      // between two pages with covers they stay, and turn to the new songs
      if (this.said === "none") this.expect("none")
      else if (this.coming !== "covers") this.page?.setShelf(null)
      return
    }
    this.coming = "covers"
    this.shelf = { songs, at }
    this.page?.setShelf(songs, at)
  }


  private dropShelf(): void {
    this.shelf = null
    this.page?.setShelf(null)
  }

  turnShelf(index: number): void {
    if (this.shelf) this.shelf.at = index
    this.scene?.turnShelf(index)
  }

  setShelfPlace(place: ShelfPlace): void {
    this.shelfPlace = place
    this.pushPlace()
  }

  /** The covers stand as large as in the song page, not lower than `foot`; null: in the page's room again. */
  standWhole(foot: number | null): void {
    this.wholeFoot = foot
    this.pushPlace()
  }

  private pushPlace(): void {
    const place = this.wholeFoot === null ? this.shelfPlace : { x: 0, foot: this.wholeFoot, size: 1, whole: true }
    if (place) this.scene?.setShelfPlace(place)
  }

  /** Where the words under the song page's cover begin; Infinity without words. */
  setTitleTop(y: number): void {
    this.titleTop = y
    this.scene?.setTitleTop(y)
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

  /** `copy` is called in every frame while the scene's picture can be read. */
  onPicture(copy: (scene: HTMLCanvasElement) => void): () => void {
    this.copies.add(copy)
    this.redraw()
    return () => void this.copies.delete(copy)
  }

  picture(scene: HTMLCanvasElement): void {
    for (const copy of this.copies) copy(scene)
  }

  /** The next frame is drawn whatever it was left out for. */
  redraw(): void {
    this.scene?.redraw()
  }

  private watch(element: Element): void {
    if (typeof ResizeObserver === "undefined") return
    this.observer ??= new ResizeObserver(() => this.measure())
    this.observer.observe(element)
  }

  private feed(): void {
    this.pushCovers()
    this.songs = this.queue.map((s) => ({ id: s.id, coverId: coverId(s), duration: s.duration ?? 0 }))
    this.pushSongs()
    this.askLevels()
  }

  /** The queue as it is, or as it would be with the cover in the hand let go. */
  private pushSongs(): void {
    const { held } = useStage.getState()
    if (held) this.scene?.setSong(carried(this.songs, held), indexAfter(this.index, held), this.loop)
    else this.scene?.setSong(this.songs, this.index, this.loop)
  }

  /** The queue's nearest, the wall's, and those on the ground as far as there is room: never more than `most`. */
  private coversToHold(ground: SceneCover[]): SceneCover[] {
    // a phone holds fewer, and is turned while it runs
    const limit = Math.min(coverLimit(), this.most)
    const held = new Map<string, SceneCover>()
    // the playing song's surroundings before all, then what stands on the wall, then what lies on the ground
    for (const covers of [distinct(nearSongs(this.queue, this.index, this.loop)), this.wall?.covers ?? [], ground]) {
      for (const cover of covers) if (!held.has(cover.id)) held.set(cover.id, cover)
    }
    return [...held.values()].slice(0, limit)
  }

  private pushCovers(): void {
    if (!this.scene) return
    const ground = this.library.length ? distinct(this.library) : this.art
    this.scene.setFloor(ground)
    const covers = this.coversToHold(ground)
    // a new address (another port, another picture) counts as a change; another order does not
    const held = covers.map((c) => `${c.id} ${c.thumbUrl}`).sort().join("\n")
    if (held === this.held) return
    this.held = held
    this.scene.setCovers(covers, this.wall?.expected)
    if (this.scene.gpu && this.scene.layers < covers.length) {
      // the limit shows only with a renderer. Emptied first, so that those held again get its layers
      this.most = this.scene.layers
      this.held = ""
      this.scene.setCovers([])
      return this.pushCovers()
    }
    if (this.wall) this.scene.setBoxes(this.standingBoxes(this.wall.boxes))
    // a bigger renderer is a new one, and it may not be granted
    useStage.setState({ flat: !this.scene.gpu })
  }

  private askLevels(): void {
    if (!this.scene || !this.queue.length) return
    const near = [this.queue[this.index], this.queue[(this.index + 1) % this.queue.length]]
    this.unfollow(new Set(near.flatMap((s) => (s ? [s.id] : []))))
    for (const song of near) {
      if (!song || this.followed.has(song.id)) continue
      this.followed.set(song.id, this.options.followLevels(song, (levels) => this.scene?.setLevels(song.id, levels)))
    }
  }

  private unfollow(but?: Set<number>): void {
    for (const [id, end] of this.followed) {
      if (but?.has(id)) continue
      end()
      this.followed.delete(id)
    }
  }
}
