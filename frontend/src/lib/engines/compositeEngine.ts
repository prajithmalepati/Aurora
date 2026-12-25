/**
 * compositeEngine.ts — the engine the orchestrator actually holds.
 *
 * It picks a concrete engine inside `load()`: the native one when the user
 * enabled it, the app runs under Tauri and the source is a file here (a
 * library song, or the kept copy of a server's); the web engine otherwise. Once per song the other one takes over, at
 * the same second: the web engine whenever the native one fails, the native
 * one when the web engine cannot decode a local library song. An error
 * reported after both failed carries `bothFailed`.
 */

import { useSettingsStore } from "@/stores/settingsStore"
import type {
  PlaybackEngine,
  PlaybackEvent,
  PlaybackEventHandler,
  PlaybackEventPayloads,
  PlaybackSource,
} from "@/types/playback"
import { NativeEngine } from "./nativeEngine"

const EVENTS: PlaybackEvent[] = ["play", "pause", "end", "load", "loaderror", "playerror", "devicelost", "buffering"]

function underTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window
}

/** MediaError: the file could not be decoded, or is called unsupported. */
const UNDECODABLE = [3, 4]

function codeOf(failure: unknown): number | null | undefined {
  return (failure as { code?: number | null } | null)?.code
}

function nativeCanOpen(source: PlaybackSource): boolean {
  return underTauri() && !!source.local && !!source.songId
}

/** Whether the web engine gave up on a song that the native one may still play. */
function nativeCanDecode(source: PlaybackSource, failure: unknown): boolean {
  const code = codeOf(failure)
  return typeof code === "number" && UNDECODABLE.includes(code) && nativeCanOpen(source)
}

function wantsNative(source: PlaybackSource): boolean {
  return useSettingsStore.getState().audioEngine === "native" && nativeCanOpen(source)
}

export class CompositeEngine implements PlaybackEngine {
  private inner: PlaybackEngine | null = null
  private source: PlaybackSource | null = null
  private isNative = false
  /** The listener had this song's load event. */
  private announced = false
  private fellBack = false
  /** What the first engine said, while the other one is having its try. */
  private firstFailure: unknown = null
  /** Where the song stands while the second engine loads it. */
  private resuming: { at: number; duration: number } | null = null
  private wantPlay = false
  private volume = 1
  private dead = false
  private listeners = new Map<PlaybackEvent, Set<(payload: unknown) => void>>()

  private createWeb: () => PlaybackEngine
  private createNative: () => PlaybackEngine

  constructor(
    createWeb: () => PlaybackEngine,
    createNative: () => PlaybackEngine = () => new NativeEngine(),
  ) {
    this.createWeb = createWeb
    this.createNative = createNative
  }

  private emit<E extends PlaybackEvent>(event: E, payload: PlaybackEventPayloads[E]): void {
    this.listeners.get(event)?.forEach((handler) => handler(payload))
  }

  private attach(engine: PlaybackEngine): void {
    for (const event of EVENTS) {
      engine.on(event, ((payload: unknown) => {
        if (engine !== this.inner || this.dead) return
        this.onInner(event, payload)
      }) as PlaybackEventHandler<typeof event>)
    }
  }

  private onInner(event: PlaybackEvent, payload: unknown): void {
    if (event === "load") {
      this.resuming = null
      // A second load event would send the listener back to the song's start
      if (this.announced) return
      this.announced = true
    }
    if (event === "devicelost") this.wantPlay = false
    if (event === "loaderror" || event === "playerror") {
      this.onFailure(event, payload)
      return
    }
    this.emit(event, payload as never)
  }

  private onFailure(event: "loaderror" | "playerror", payload: unknown): void {
    const source = this.source
    if (source && !this.fellBack && (this.isNative || nativeCanDecode(source, payload))) {
      this.fallBack(source, payload)
      return
    }
    this.resuming = null
    this.emit(event, (this.fellBack ? this.bothFailures(payload) : payload) as never)
  }

  /** The web engine's report is the better one, unless it does not know why. */
  private bothFailures(second: unknown): unknown {
    const [web, native] = this.isNative ? [this.firstFailure, second] : [second, this.firstFailure]
    const report = typeof codeOf(web) === "number" || typeof native !== "object" ? web : native
    return typeof report === "object" ? { ...report, bothFailed: true } : report
  }

  private fallBack(source: PlaybackSource, failure: unknown): void {
    const failed = this.inner!
    const wasNative = this.isNative
    console.warn(`[audio] ${wasNative ? "native engine failed, using web engine" : "web engine failed, using native engine"}`, failure)
    this.fellBack = true
    this.firstFailure = failure
    this.resuming = this.announced ? { at: failed.position(), duration: failed.duration() } : null
    this.inner = null
    failed.off("play")
    failed.unload()
    this.start(wasNative ? this.createWeb() : this.createNative(), !wasNative)
    this.loadInner(source)
    if (this.resuming && this.resuming.at > 0) this.inner!.seek(this.resuming.at)
    if (this.wantPlay) this.inner!.play()
  }

  /** Load with the volume in effect before any sound: the web engine has
   *  nothing to set it on until load() has run, so it is applied again after. */
  private loadInner(source: PlaybackSource): void {
    this.inner!.setVolume(this.volume)
    this.inner!.load(source)
    this.inner!.setVolume(this.volume)
  }

  private start(engine: PlaybackEngine, native: boolean): void {
    this.inner = engine
    this.isNative = native
    this.attach(engine)
  }

  load(source: PlaybackSource): void {
    if (this.dead) return
    this.inner?.unload()
    this.source = source
    this.announced = false
    this.fellBack = false
    this.firstFailure = null
    this.resuming = null
    this.wantPlay = false
    const native = wantsNative(source)
    this.start(native ? this.createNative() : this.createWeb(), native)
    this.loadInner(source)
  }

  play(): void {
    if (!this.inner) return
    this.wantPlay = true
    this.inner.play()
  }

  pause(): void {
    this.wantPlay = false
    this.inner?.pause()
  }

  stop(): void {
    this.wantPlay = false
    this.inner?.stop()
  }

  unload(): void {
    this.dead = true
    this.inner?.unload()
    this.inner = null
  }

  seek(seconds: number): void {
    if (this.resuming) this.resuming.at = seconds
    this.inner?.seek(seconds)
  }

  position(): number {
    return this.resuming?.at ?? this.inner?.position() ?? 0
  }

  duration(): number {
    return this.resuming?.duration ?? this.inner?.duration() ?? 0
  }

  setVolume(volume: number): void {
    this.volume = volume
    this.inner?.setVolume(volume)
  }

  getVolume(): number {
    return this.inner ? this.inner.getVolume() : this.volume
  }

  fade(from: number, to: number, durationMs: number): void {
    this.volume = to
    this.inner?.fade(from, to, durationMs)
  }

  isPlaying(): boolean {
    return this.inner?.isPlaying() ?? false
  }

  isLoaded(): boolean {
    return this.inner?.isLoaded() ?? false
  }

  fromShell(): boolean {
    return this.isNative
  }

  resetToStart(): void {
    this.inner?.resetToStart()
  }

  on<E extends PlaybackEvent>(event: E, handler: PlaybackEventHandler<E>): void {
    let set = this.listeners.get(event)
    if (!set) {
      set = new Set()
      this.listeners.set(event, set)
    }
    set.add(handler as (payload: unknown) => void)
  }

  off<E extends PlaybackEvent>(event: E, handler?: PlaybackEventHandler<E>): void {
    if (!handler) {
      this.listeners.delete(event)
      return
    }
    this.listeners.get(event)?.delete(handler as (payload: unknown) => void)
  }
}
