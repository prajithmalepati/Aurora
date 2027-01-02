/**
 * howlerCompat.ts — Safe wrappers around Howler.js private APIs.
 *
 * Howler exposes a public API for most operations, but four audio-engine
 * touches require reaching into internal properties:
 *   1. `Howler.ctx` — the shared AudioContext (for resume after suspend).
 *   2. `_sounds[0]._node` — the underlying HTMLAudioElement (for gapless
 *      currentTime reset).
 *   3. `Howler._canPlayEvent` — what it waits for before it plays.
 *   4. `_queue`, `_playLock`, `_loadQueue` — what a song still has to do once it can.
 *
 * All are guarded by feature detection and degrade to no-ops when the
 * internal shape changes. This keeps the private-API access contained
 * in one file, making Howler upgrades/forks auditable at a glance.
 */

import { Howl, Howler } from "howler"

/**
 * Start as soon as a song can play. Howler waits for "canplaythrough" when a song is not ready at the moment it should
 * start; a busy machine may stay at "canplay" for good, and the song then never starts.
 */
export function startWhenPlayable(): void {
  const howler = Howler as unknown as { _canPlayEvent?: string }
  if (howler._canPlayEvent) howler._canPlayEvent = "canplay"
}

interface Waiting {
  /** `to`: the place a jump goes to, noted by seekHowl */
  _queue?: { event: string; to?: number }[]
  _playLock?: boolean
  _loadQueue?: () => void
}

/** How loud the song is. While it cannot be told yet, Howler notes every call: only the last one counts, in the place of
 *  the first, as one before the start is there for the song to begin with. */
export function setHowlVolume(howl: Howl, volume: number): void {
  const { _queue: queue } = howl as unknown as Waiting
  const before = queue?.length ?? 0
  howl.volume(volume)
  if (!queue || queue.length <= before) return
  const last = queue.pop()!
  const first = queue.findIndex((task) => task.event === "volume")
  if (first < 0) return void queue.push(last)
  const others = queue.filter((task) => task.event !== "volume")
  others.splice(first, 0, last)
  queue.splice(0, queue.length, ...others)
}

/**
 * To be called when a song has begun. What was asked of it while it began waits in Howler's queue, and where the start
 * itself did not come from that queue nothing else works it off: a song that began after its fade would stay silent.
 */
export function workOff(howl: Howl): void {
  const waiting = howl as unknown as Waiting
  if (waiting._queue?.length && !waiting._playLock) waiting._loadQueue?.()
}

/**
 * Go to a place in the song. While it loads, Howler notes every call and later goes to one place after the other, with a
 * scrap of sound at each: only the last one counts, and comes before anything is heard.
 */
export function seekHowl(howl: Howl, seconds: number): void {
  const { _queue: queue, _playLock: starting } = howl as unknown as Waiting
  const before = queue?.length ?? 0
  howl.seek(seconds)
  if (!queue || queue.length <= before) return
  const last = Object.assign(queue.pop()!, { to: seconds })
  // a start that is under way stands first until it is done
  const first = starting && queue[0]?.event === "play" ? [queue[0]] : []
  const others = queue.slice(first.length).filter((task) => task.event !== "seek")
  queue.splice(0, queue.length, ...first, last, ...others)
}

/** Where the song is, or is about to be: while a jump waits for its sound, Howler still names the place before it. */
export function placeOf(howl: Howl): number {
  const waiting = (howl as unknown as Waiting)._queue?.find((task) => task.to !== undefined)
  const at: unknown = waiting?.to ?? howl.seek()
  return typeof at === "number" ? at : 0
}

/**
 * Resume the shared Howler AudioContext if it exists and is suspended.
 * Must be called in a user-gesture handler or the leaf effect closest
 * to the gesture — the browser may reject resume() otherwise.
 */
export function resumeAudioContext(): void {
  try {
    const ctx: AudioContext | undefined = (window as Window & { Howler?: { ctx?: AudioContext } }).Howler?.ctx
    if (ctx?.state === "suspended") {
      ctx.resume().catch(() => {
        // Browser autoplay policy may reject — safe to ignore.
      })
    }
  } catch {
    // Howler global missing or ctx shape changed — no-op.
  }
}

/**
 * Reset the underlying audio element's currentTime to 0 for gapless
 * transitions. This avoids a sub-second silence gap when the new
 * Howl starts playing from its default position.
 *
 * Only effective when the Howl uses HTML5 Audio (html5: true).
 * Web Audio mode does not expose `_node` and this is a no-op.
 */
export function resetAudioNodeTime(howl: Howl): void {
  try {
    const node = (howl as unknown as { _sounds?: { _node?: HTMLAudioElement }[] })._sounds?.[0]?._node
    if (node && typeof node.currentTime === "number") {
      node.currentTime = 0
    }
  } catch {
    // Private API shape changed or element not yet created — no-op.
  }
}
