/* The covers that stand above a list: the song page's carousel, holding the page's own songs. A turn never goes further
   than three places. When the song asked for is further away, the covers in between change into its neighbours while
   they turn, so that pointing down a long list stays calm. */
import type { SceneCover } from "./scene"
import { clamp } from "./math"
import { spring, step } from "./spring"

export interface ShelfSongs {
  length: number
  id(index: number): number
  cover(index: number): SceneCover
}

/** places to each side of the middle that can be seen */
export const BEHIND = 4
export const AHEAD = 5
const FURTHEST = 3
/** how large the front cover is, in heights of the room above the list */
export const STANDS = 0.58
/** how much ground with its covers lies before them, in heights of the room too */
export const GROUND = 0.23
/** seconds a cover takes to change into another */
const CHANGE = 0.2

/** What stands where a cover is not there yet. */
export const SLEEVE: SceneCover = { id: "sleeve", thumbUrl: null, heroUrl: null, letter: "", hue: 0 }

interface Slot {
  song: number
  /** null where the list has ended */
  cover: SceneCover | null
  /** the cover it changes from */
  was: SceneCover | null
  /** how far it has changed */
  mix: number
}

/** One cover to draw: `place` counts from the middle. */
export interface ShelfCover {
  song: number
  cover: SceneCover
  place: number
  alpha: number
}

export class Shelf {
  /** the place in the middle */
  readonly slide = spring(0, 0.52)
  private songs: ShelfSongs = { length: 0, id: () => -1, cover: () => SLEEVE }
  private slots = new Map<number, Slot>()
  private middle = 0

  get length(): number {
    return this.songs.length
  }

  /** the song in the middle, or the one it turns to */
  get at(): number {
    return this.middle
  }

  /** the cover in the middle */
  get front(): SceneCover | null {
    return this.slots.get(this.slide.t)?.cover ?? null
  }

  empty(): void {
    this.slots.clear()
    this.slide.v = this.slide.t
    this.slide.s = 0
  }

  /** The cover in the middle is there already, and does not have to come out of a sleeve. */
  showFront(): void {
    const slot = this.slots.get(this.slide.t)
    if (slot) Object.assign(slot, { was: null, mix: 1 })
  }

  /** The place of a song in the list, looked for around `near` first. */
  find(id: number, near = this.middle): number {
    const n = this.songs.length
    for (let d = 0; d < n; d++) {
      if (near + d < n && this.songs.id(near + d) === id) return near + d
      if (d && near - d >= 0 && near - d < n && this.songs.id(near - d) === id) return near - d
    }
    return -1
  }

  idAt(index: number): number {
    return index >= 0 && index < this.songs.length ? this.songs.id(index) : -1
  }

  /** Another list, or the same one with more songs or in another order. */
  fill(songs: ShelfSongs, at: number): void {
    const before = this.slots.get(this.slide.t)
    const was = this.idAt(this.middle)
    this.songs = songs
    this.middle = clamp(at, 0, Math.max(0, songs.length - 1))
    // the same song still in the middle: nothing turns
    if (before && was !== -1 && was === this.idAt(this.middle)) return this.deal()
    if (this.slots.size) this.slide.t += 1
    this.deal()
  }

  turn(to: number): void {
    const index = clamp(to, 0, Math.max(0, this.songs.length - 1))
    if (index === this.middle) return
    this.slide.t += clamp(index - this.middle, -FURTHEST, FURTHEST)
    this.middle = index
    this.deal()
  }

  /** Stand exactly as another carousel does whose middle is `off` places from its target. */
  match(off: number, speed: number): void {
    this.slide.v = this.slide.t + off
    this.slide.s = speed
  }

  /** Returns whether anything still moves. `ready` says whether a cover's picture can be drawn. */
  advance(dt: number, ready: (cover: SceneCover) => boolean, still: boolean): boolean {
    let moving = false
    if (still) {
      this.slide.v = this.slide.t
      this.slide.s = 0
    } else for (let i = 0; i < 2; i++) moving = step(this.slide, dt / 2) || moving
    for (const [place, slot] of this.slots) {
      const away = place - this.slide.v
      const later = place - this.slide.t
      if ((later < -BEHIND || later > AHEAD) && (away < -BEHIND || away > AHEAD)) {
        this.slots.delete(place)
        continue
      }
      if (slot.mix >= 1 || (slot.cover && !ready(slot.cover))) continue
      slot.mix = still ? 1 : Math.min(1, slot.mix + dt / CHANGE)
      moving = true
      if (slot.mix < 1) continue
      slot.was = null
      if (!slot.cover) this.slots.delete(place)
    }
    return moving
  }

  covers(): ShelfCover[] {
    const out: ShelfCover[] = []
    for (const [at, slot] of this.slots) {
      const place = at - this.slide.v
      if (slot.was) out.push({ song: slot.song, cover: slot.was, place, alpha: slot.cover ? 1 : 1 - slot.mix })
      if (slot.cover) out.push({ song: slot.song, cover: slot.cover, place, alpha: slot.mix })
    }
    return out
  }

  /** Give every place around the middle its song; one that shows another changes into it. */
  private deal(): void {
    for (let d = -BEHIND; d <= AHEAD; d++) {
      const place = this.slide.t + d
      const index = this.middle + d
      const song = index >= 0 && index < this.songs.length ? index : -1
      const cover = song >= 0 ? this.songs.cover(song) : null
      const slot = this.slots.get(place)
      if (!slot) {
        if (cover) this.slots.set(place, { song, cover, was: SLEEVE, mix: 0 })
        continue
      }
      slot.song = song
      if (slot.cover?.id === cover?.id && slot.cover?.heroUrl === cover?.heroUrl) continue
      // one that had hardly begun to change goes on from what can be seen
      if (slot.mix > 0.5) slot.was = slot.cover
      slot.cover = cover
      slot.mix = 0
    }
  }
}
