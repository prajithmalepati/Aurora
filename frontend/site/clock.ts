/* Where the song is. Until somebody presses play the song runs without sound: the light has something to follow, and
   nobody's room fills with music they did not ask for. */
import { LENGTH } from "./songs"

export class Clock {
  readonly audio = new Audio()
  sounding = false
  private from = 0
  private at = performance.now()
  private running = false

  constructor(ended: () => void) {
    this.audio.preload = "none"
    this.audio.addEventListener("ended", ended)
  }

  get playing(): boolean {
    return this.running
  }

  position = (): number => {
    if (this.sounding) return Math.min(LENGTH, this.audio.currentTime)
    return Math.min(LENGTH, this.from + (this.running ? (performance.now() - this.at) / 1000 : 0))
  }

  load(url: string): void {
    this.audio.src = url
    this.from = 0
    this.at = performance.now()
    if (this.sounding && this.running) void this.start()
  }

  seek(to: number): void {
    this.from = to
    this.at = performance.now()
    if (this.sounding) this.audio.currentTime = to
  }

  /** The silent run, from where it stands. */
  runSilently(on: boolean): void {
    this.from = this.position()
    this.at = performance.now()
    this.running = on
  }

  async play(): Promise<void> {
    const here = this.position()
    if (!this.sounding) {
      this.sounding = true
      this.audio.currentTime = here
    }
    this.running = true
    await this.start()
  }

  pause(): void {
    this.from = this.position()
    this.running = false
    this.audio.pause()
  }

  private async start(): Promise<void> {
    try {
      await this.audio.play()
    } catch (error) {
      // another song was asked for before this one began: that one plays
      if (!(error instanceof DOMException && error.name === "AbortError")) throw error
    }
  }
}
