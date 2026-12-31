/* Two times. The song's own: it stands at the start until somebody presses play, for a browser lets no page make a sound
   before that. And the light's: the sky follows the song from the first moment, without a sound. */
import { LENGTH } from "./songs"

export class Clock {
  readonly audio = new Audio()
  /** somebody has pressed play: from here on the sky follows what is heard */
  heard = false
  private on = false
  private from = 0
  private at = performance.now()
  private moving = false

  constructor(ended: () => void) {
    this.audio.preload = "none"
    this.audio.addEventListener("ended", ended)
  }

  /** a song sounds */
  get sounding(): boolean {
    return this.heard && this.on
  }

  /** the sky moves */
  get lit(): boolean {
    return this.heard ? this.on : this.moving
  }

  /** Where the song is, for the seek bar. */
  position = (): number => (this.heard ? Math.min(LENGTH, this.audio.currentTime) : 0)

  /** Where the light is. */
  light = (): number => (this.heard ? this.position() : Math.min(LENGTH, this.from + (this.moving ? (performance.now() - this.at) / 1000 : 0)))

  load(url: string): void {
    this.audio.src = url
    this.from = 0
    this.at = performance.now()
    if (this.sounding) void this.start()
  }

  seek(to: number): void {
    this.audio.currentTime = to
  }

  /** The light's run without a sound, from where it stands. */
  shine(on: boolean): void {
    this.from = this.light()
    this.at = performance.now()
    this.moving = on
  }

  async play(): Promise<void> {
    this.heard = this.on = true
    await this.start()
  }

  pause(): void {
    this.on = false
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
