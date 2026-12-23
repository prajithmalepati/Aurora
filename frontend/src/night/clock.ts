/* A smooth playhead. The store moves four times a second; between two updates this adds the time that has passed. */

export interface ClockState {
  songId: number | null
  /** seconds, as last reported */
  seek: number
  playing: boolean
  buffering: boolean
  duration: number
}

/** A forward report closer than this to what is shown is an ordinary update, not a seek. */
const SAME_PLACE = 0.75
/** how far the clock runs on its own before it waits for the next report */
const MAX_AHEAD = 1.5

export class SmoothClock {
  private state: ClockState = { songId: null, seek: 0, playing: false, buffering: false, duration: 0 }
  private base = 0
  private at = 0
  /** never show less than this until the next seek */
  private floor = 0
  private now: () => number

  constructor(now: () => number = () => performance.now()) {
    this.now = now
  }

  set(state: ClockState): void {
    const last = this.state
    const shown = this.get()
    this.state = state
    const newSong = state.songId !== last.songId
    if (!newSong && state.seek === last.seek) {
      // started, stopped or stalled: carry on from what is on screen
      if (state.playing !== last.playing || state.buffering !== last.buffering) this.anchor(shown, shown)
      return
    }
    // the store only ever goes back when someone seeks
    const ordinary = !newSong && state.seek > last.seek && Math.abs(state.seek - shown) < SAME_PLACE
    this.anchor(state.seek, ordinary ? shown : state.seek)
  }

  get(): number {
    const { playing, buffering, duration } = this.state
    const running = playing && !buffering
    const passed = running ? Math.min(MAX_AHEAD, (this.now() - this.at) / 1000) : 0
    const at = Math.max(this.base + passed, this.floor, 0)
    return duration > 0 ? Math.min(at, duration) : at
  }

  private anchor(base: number, floor: number): void {
    this.base = base
    this.floor = floor
    this.at = this.now()
  }
}
