/**
 * compositeEngine.ts — the engine the orchestrator actually holds.
 *
 * It picks a concrete engine inside `load()`: the native one when the user
 * enabled it, the app runs under Tauri and the source is a local library
 * song; the web engine otherwise. If the native engine fails to load before
 * it ever started playing, the same source is retried once on the web engine.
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

function wantsNative(source: PlaybackSource): boolean {
  return (
    useSettingsStore.getState().audioEngine === "native" &&
    underTauri() &&
    !!source.local &&
    !!source.songId
  )
}

export class CompositeEngine implements PlaybackEngine {
  private inner: PlaybackEngine | null = null
  private source: PlaybackSource | null = null
  private isNative = false
  private played = false
  private fellBack = false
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
    if ((event === "loaderror" || event === "playerror") && this.isNative && !this.played && !this.fellBack && this.source) {
      this.fallBack(payload)
      return
    }
    this.emit(event, payload as never)
  }

  private fallBack(reason: unknown): void {
    console.warn("[audio] native engine failed, using web engine", reason)
    this.fellBack = true
    const failed = this.inner
    const source = this.source!
    this.inner = null
    failed?.off("play")
    failed?.unload()
    this.start(this.createWeb(), false)
    this.loadInner(source)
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
