/**
 * compositeEngine.ts — the engine the orchestrator actually holds.
 *
 * It picks a concrete engine inside `load()`: the native one when the user
 * enabled it, the app runs under Tauri and the source is a local library
 * song; the web engine otherwise. If the native engine fails to load before
 * it ever started playing, the same source is retried once on the web engine.
 * If the web engine cannot decode a local library song, the native one gets
 * one try. An error reported after both failed carries `bothFailed`.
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

const EVENTS: PlaybackEvent[] = ["play", "pause", "end", "load", "loaderror", "playerror", "buffering"]

function underTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window
}

/** MediaError: the file could not be decoded, or is called unsupported. */
const UNDECODABLE = [3, 4]

function nativeCanOpen(source: PlaybackSource): boolean {
  return underTauri() && !!source.local && !!source.songId
}

function wantsNative(source: PlaybackSource): boolean {
  return useSettingsStore.getState().audioEngine === "native" && nativeCanOpen(source)
}

export class CompositeEngine implements PlaybackEngine {
  private inner: PlaybackEngine | null = null
  private source: PlaybackSource | null = null
  private isNative = false
  private played = false
  private fellBack = false
  /** What the web engine said, while the native one is having its try. */
  private webFailure: object | null = null
  /** Where to go on in the native engine after a failure in mid-song. */
  private resuming = false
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
    if (event === "play") this.played = true
    // The listener had this song's load event already; a second one would
    // send them back to its start
    if (event === "load" && this.resuming) {
      this.resuming = false
      return
    }
    if (event === "loaderror" || event === "playerror") {
      this.onFailure(event, payload)
      return
    }
    this.emit(event, payload as never)
  }

  private onFailure(event: "loaderror" | "playerror", payload: unknown): void {
    const source = this.source
    if (source && !this.fellBack) {
      if (this.isNative && !this.played) {
        this.fallBackToWeb(source, payload)
        return
      }
      const code = (payload as { code?: number } | null)?.code
      if (!this.isNative && code !== undefined && UNDECODABLE.includes(code) && nativeCanOpen(source)) {
        this.fallBackToNative(source, payload as object)
        return
      }
      this.emit(event, payload as never)
      return
    }
    // Both engines have had it: what the web engine said is the better report
    const report = this.webFailure ?? payload
    const marked = !this.isNative || this.webFailure !== null
    this.emit(event, (marked && typeof report === "object" ? { ...report, bothFailed: true } : report) as never)
  }

  private swap(source: PlaybackSource, engine: PlaybackEngine, native: boolean): void {
    this.fellBack = true
    const failed = this.inner
    this.inner = null
    failed?.off("play")
    failed?.unload()
    this.start(engine, native)
    this.loadInner(source)
  }

  private fallBackToWeb(source: PlaybackSource, reason: unknown): void {
    console.warn("[audio] native engine failed, using web engine", reason)
    this.swap(source, this.createWeb(), false)
    if (this.wantPlay) this.inner!.play()
  }

  private fallBackToNative(source: PlaybackSource, failure: object): void {
    console.warn("[audio] web engine failed, using native engine", failure)
    const at = this.played ? (this.inner?.position() ?? 0) : 0
    this.webFailure = failure
    this.resuming = this.played
    this.swap(source, this.createNative(), true)
    if (at > 0) this.inner!.seek(at)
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
    this.played = false
    this.fellBack = false
    this.webFailure = null
    this.resuming = false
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
    this.inner?.seek(seconds)
  }

  position(): number {
    return this.inner?.position() ?? 0
  }

  duration(): number {
    return this.inner?.duration() ?? 0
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
