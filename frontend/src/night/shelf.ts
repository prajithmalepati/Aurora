/* The covers that stand above a list: the song page's carousel, holding the page's own songs. A turn never goes further
   than three places. When the song asked for is further away, the covers in between change into its neighbours while
   they turn, so that pointing down a long list stays calm. */
import type { SceneCover } from "./scene"
import { clamp } from "./math"
import { spring, step, type Spring } from "./spring"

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

/** How one move of one entry went: where each place's entry was before it, and where each one of before is now.
 *  Null when the two lists differ in any other way. */
export function oneMove(n: number, was: (i: number) => number, is: (i: number) => number) {
  let i = 0
  while (i < n && was(i) === is(i)) i++
  let j = n - 1
  while (j > i && was(j) === is(j)) j--
  if (i >= j) return null
  const shifted = (by: number) => {
    for (let k = i; k <= j; k++) if (k !== (by > 0 ? j : i) && is(k) !== was(k + by)) return false
    return true
  }
  // taken from the front of the stretch to its end, or the other way round
  const on = is(j) === was(i) && shifted(1)
  if (!on && !(is(i) === was(j) && shifted(-1))) return null
  const [out, to, by] = on ? [i, j, 1] : [j, i, -1]
  const moved = (k: number, at: number, goes: number, step: number) =>
    k === at ? goes : k >= i && k <= j ? k + step : k
  return { from: (k: number) => moved(k, to, out, by), to: (k: number) => moved(k, out, to, -by) }
}

/** A cover on its way to another place: how many places it still is from its own. */
export const changing = (off: number): Spring => ({ ...spring(0, 0.3), v: off })

/** Where it is drawn among the others: of two that pass, the one coming forward is in front, and all go behind the
 *  cover in the middle. */
export const depth = (place: number, own: number) => 0.4 * Math.abs(place) + 0.6 * Math.abs(own)

/** A place just out of sight, for a cover that leaves or arrives. */
export const inSight = (place: number) => clamp(place, -BEHIND - 1, AHEAD + 1)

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
  /** places from where it belongs, after the list was put in another order */
  off: Spring
}

/** One cover to draw: `place` counts from the middle. */
export interface ShelfCover {
  song: number
  cover: SceneCover
  place: number
  /** lower is in front */
  z: number
  alpha: number
}

export class Shelf {
  /** the place in the middle */
  readonly slide = spring(0, 0.52)
  private songs: ShelfSongs = { length: 0, id: () => -1, cover: () => SLEEVE }
  private slots = new Map<number, Slot>()
  /** covers whose new place is out of sight, until they are there; `to` counts from the middle's place */
  private leaving: { to: number; slot: Slot }[] = []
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
    this.leaving = []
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
    const [old, stood] = [this.songs, this.middle]
    this.songs = songs
    this.middle = clamp(at, 0, Math.max(0, songs.length - 1))
    const move = songs.length === old.length ? oneMove(songs.length, (i) => old.id(i), (i) => songs.id(i)) : null
    if (move && move.from(this.middle) === stood && this.slots.size) return this.exchange(move, stood)
    // the same song still in the middle: nothing turns
    if (before && was !== -1 && was === this.idAt(this.middle)) return this.deal()
    if (this.slots.size) this.slide.t += 1
    this.deal()
  }

  /** One song was moved and the one in the middle stays: the covers go from where they are to their new places. */
  private exchange(move: NonNullable<ReturnType<typeof oneMove>>, stood: number): void {
    const { t } = this.slide
    const shown = new Map<number, { at: number; slot: Slot }>()
    for (const [place, slot] of this.slots) if (slot.song >= 0) shown.set(slot.song, { at: place - t + slot.off.v, slot })
    for (const { to, slot } of this.leaving) shown.set(slot.song, { at: to + slot.off.v, slot })
    this.slots.clear()
    this.leaving = []
    const put = (song: number, place: number) => {
      const was = move.from(song)
      const seen = shown.get(was)
      shown.delete(was)
      const slot = seen?.slot ?? { song, cover: this.songs.cover(song), was: null, mix: 1, off: changing(0) }
      slot.song = song
      slot.off.v = (seen ? seen.at : inSight(was - stood)) - place
      return slot
    }
    for (let d = -BEHIND; d <= AHEAD; d++) {
      const song = this.middle + d
      if (song >= 0 && song < this.songs.length) this.slots.set(t + d, put(song, d))
    }
    for (const was of [...shown.keys()]) {
      const song = move.to(was)
      const to = inSight(song - this.middle)
      this.leaving.push({ to, slot: put(song, to) })
    }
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
    for (const { off } of [...this.slots.values(), ...this.leaving.map((l) => l.slot)]) {
      if (still) off.v = off.s = 0
      else if (off.v || off.s) for (let i = 0; i < 2; i++) moving = step(off, dt / 2) || moving
    }
    this.leaving = this.leaving.filter(({ slot }) => slot.off.v || slot.off.s)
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
    const add = (to: number, slot: Slot) => {
      const own = to - this.slide.v
      const place = own + slot.off.v
      const at = { song: slot.song, place, z: depth(place, own) }
      if (slot.was) out.push({ ...at, cover: slot.was, alpha: slot.cover ? 1 : 1 - slot.mix })
      if (slot.cover) out.push({ ...at, cover: slot.cover, alpha: slot.mix })
    }
    for (const [at, slot] of this.slots) add(at, slot)
    for (const { to, slot } of this.leaving) add(this.slide.t + to, slot)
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
        if (cover) this.slots.set(place, { song, cover, was: SLEEVE, mix: 0, off: changing(0) })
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
