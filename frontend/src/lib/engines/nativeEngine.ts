/**
 * nativeEngine.ts — PlaybackEngine over the Rust audio engine in the Tauri
 * shell (commands `audio_*`, events on "aurora-audio").
 *
 * The orchestrator reads position/duration/volume/isPlaying synchronously on
 * its hot path, so this adapter keeps shadow state fed by engine events
 * (position arrives ~10 Hz and is extrapolated in between). Commands are sent
 * one at a time, in order. `audio_load` resolves only after the shell has
 * enqueued the load on the engine, so a play sent after it is ordered behind
 * the load on the engine's single command channel.
 * Only a song id crosses to the shell; it resolves the file itself.
 */

import { invoke } from "@tauri-apps/api/core"
import { listen } from "@tauri-apps/api/event"
import { useSettingsStore } from "@/stores/settingsStore"
import type {
  FailureReason,
  PlaybackEngine,
  PlaybackEvent,
  PlaybackEventHandler,
  PlaybackEventPayloads,
  PlaybackFailure,
  PlaybackSource,
} from "@/types/playback"

type NativeEvent =
  | { type: "load"; voice: string; duration: number }
  | { type: "loaderror"; voice: string; reason: FailureReason; message: string }
  | { type: "play"; voice: string }
  | { type: "pause"; voice: string }
  | { type: "end"; voice: string }
  | { type: "playerror"; voice: string; reason: FailureReason; message: string }
  | { type: "devicelost"; voice: string; at_play: boolean; message: string }
  | { type: "buffering"; voice: string; buffering: boolean }
  | { type: "position"; voice: string; secs: number }

/** The numbers the web engine has for the same: could not be decoded, not supported. */
const CODES: Record<FailureReason, number | null> = { file: 3, format: 4, device: null, engine: null }

function failure(reason: FailureReason, message: unknown): PlaybackFailure {
  return { code: CODES[reason], name: `native ${reason} error`, message: String(message), reason }
}

const voices = new Map<string, NativeEngine>()
let listening: Promise<unknown> | null = null

/** What the shell was last told; it starts with the equalizer off. */
let toldGains: readonly number[] | null = null
let telling = false

/** Gives the shell the newest equalizer setting, one call at a time: a slider moves faster than calls return. */
async function tellEqualizer(): Promise<void> {
  if (telling) return
  telling = true
  try {
    for (;;) {
      const { equalizer, audioEngine } = useSettingsStore.getState()
      // With the usual engine, songs that only this one can open would sound unlike the rest.
      const gains = equalizer.on && audioEngine === "native" ? equalizer.gains : null
      if (gains === toldGains) return
      await invoke("audio_set_equalizer", { gains })
      toldGains = gains
    }
  } catch (err) {
    console.warn("[audio] audio_set_equalizer failed", err)
  } finally {
    telling = false
  }
}

function ensureListening(): Promise<unknown> {
  if (!listening) {
    listening = listen<NativeEvent>("aurora-audio", (e) => {
      voices.get(e.payload.voice)?.handle(e.payload)
    })
      // A reloaded webview lost its voice ids: unload whatever the shell still
      // holds, once, before the first load of this page.
      .then(() => invoke("audio_reset").catch(() => undefined))
      .then(() => {
        useSettingsStore.subscribe(() => void tellEqualizer())
      })
      .catch((err) => {
        listening = null
        throw err
      })
  }
  return listening
}

let fallbackSeq = 0
function newVoiceId(): string {
  const c = globalThis.crypto
  return c && typeof c.randomUUID === "function"
    ? c.randomUUID()
    : `v${Date.now().toString(36)}${(fallbackSeq++).toString(36)}${Math.random().toString(36).slice(2)}`
}

interface Fade {
  from: number
  to: number
  start: number
  ms: number
}

export class NativeEngine implements PlaybackEngine {
  private voice = newVoiceId()
  private listeners = new Map<PlaybackEvent, Set<(payload: unknown) => void>>()
  private tail: Promise<unknown> = Promise.resolve()
  private started = false // load() called
  private dead = false
  private loaded = false
  private loadPending = false
  /** Told to play. */
  private playing = false
  /** The engine says that it plays: the clock runs. */
  private sounding = false
  private dur = 0
  private anchorPos = 0
  private anchorAt = 0
  private volume = 1
  private fadeState: Fade | null = null

  /** Called by the module dispatcher. */
  handle(ev: NativeEvent): void {
    if (this.dead) return
    switch (ev.type) {
      case "load":
        this.loaded = true
        this.loadPending = false
        this.dur = ev.duration
        this.emit("load", ev.duration)
        break
      case "loaderror":
        if (!this.loadPending) break // already reported (e.g. via a rejected invoke)
        this.loaded = false
        this.loadPending = false
        this.halt()
        this.emit("loaderror", failure(ev.reason, ev.message))
        break
      case "play":
        this.playing = true
        this.sounding = true
        this.anchorAt = Date.now()
        this.emit("play", undefined)
        break
      case "pause":
        this.halt()
        this.emit("pause", undefined)
        break
      case "end":
        this.halt()
        this.anchorPos = this.dur
        this.emit("end", undefined)
        break
      case "playerror":
        this.halt()
        this.snapFade()
        this.emit("playerror", failure(ev.reason, ev.message))
        break
      case "devicelost":
        this.halt()
        this.snapFade()
        this.emit("devicelost", { atPlay: ev.at_play })
        break
      case "buffering":
        // load() already announced buffering; skip the engine's echo.
        if (ev.buffering && this.loadPending) break
        this.emit("buffering", ev.buffering)
        break
      case "position":
        this.anchorPos = ev.secs
        this.anchorAt = Date.now()
        break
    }
  }

  private send(cmd: string, args: Record<string, unknown> = {}): Promise<unknown> {
    const run = this.tail.then(() => invoke(cmd, { voice: this.voice, ...args }))
    this.tail = run.catch(() => undefined)
    return run
  }

  private fire(cmd: string, args?: Record<string, unknown>): void {
    this.send(cmd, args).catch((err) => console.warn(`[audio] ${cmd} failed`, err))
  }

  private emit<E extends PlaybackEvent>(event: E, payload: PlaybackEventPayloads[E]): void {
    this.listeners.get(event)?.forEach((handler) => handler(payload))
  }

  private halt(): void {
    this.anchorPos = this.position()
    this.playing = false
    this.sounding = false
  }

  load(source: PlaybackSource): void {
    if (this.dead) return
    this.started = true
    this.loaded = false
    this.playing = false
    this.sounding = false
    this.dur = 0
    this.anchorPos = 0
    this.fadeState = null
    this.loadPending = true
    voices.set(this.voice, this)
    this.emit("buffering", true)

    const songId = Number(source.songId)
    if (!source.songId || !Number.isSafeInteger(songId)) {
      this.failLoad("no song id")
      return
    }
    this.tail = this.tail
      .then(() => ensureListening())
      .then(() => tellEqualizer())
      .then(() => invoke("audio_load", { voice: this.voice, songId }))
      .catch((err) => this.failLoad(err))
  }

  private failLoad(err: unknown): void {
    if (this.dead || !this.loadPending) return
    this.loadPending = false
    this.emit("loaderror", failure("engine", err))
  }

  play(): void {
    if (this.dead || !this.started) return
    this.playing = true
    this.send("audio_play").catch((err) => {
      // the event of the engine's end may have said so already
      if (this.dead || !this.playing) return
      this.halt()
      this.emit("playerror", failure("engine", err))
    })
  }

  pause(): void {
    if (this.dead || !this.started) return
    this.halt()
    this.snapFade()
    this.fire("audio_pause")
  }

  stop(): void {
    if (this.dead || !this.started) return
    this.halt()
    this.anchorPos = 0
    this.fire("audio_stop")
  }

  unload(): void {
    if (this.dead) return
    this.dead = true
    this.loaded = false
    this.playing = false
    voices.delete(this.voice)
    if (this.started) this.fire("audio_unload")
  }

  seek(seconds: number): void {
    if (this.dead || !this.started) return
    const s = Math.max(0, this.dur > 0 ? Math.min(seconds, this.dur) : seconds)
    this.anchorPos = s
    this.anchorAt = Date.now()
    this.fire("audio_seek", { secs: s })
  }

  position(): number {
    if (!this.loaded) return 0
    if (!this.sounding) return this.anchorPos
    const p = this.anchorPos + (Date.now() - this.anchorAt) / 1000
    return this.dur > 0 ? Math.min(p, this.dur) : p
  }

  duration(): number {
    return this.dur
  }

  setVolume(volume: number): void {
    if (this.dead) return
    this.volume = Math.max(0, Math.min(1, volume))
    this.fadeState = null
    this.fire("audio_set_volume", { volume: this.volume })
  }

  getVolume(): number {
    const f = this.fadeState
    if (!f) return this.volume
    const t = Math.min(1, (Date.now() - f.start) / f.ms)
    if (t >= 1) {
      this.volume = f.to
      this.fadeState = null
      return this.volume
    }
    return f.from + (f.to - f.from) * t
  }

  fade(from: number, to: number, durationMs: number): void {
    if (this.dead) return
    const f = Math.max(0, Math.min(1, from))
    const t = Math.max(0, Math.min(1, to))
    if (durationMs <= 0) {
      this.setVolume(t)
      return
    }
    this.volume = f
    this.fadeState = { from: f, to: t, start: Date.now(), ms: durationMs }
    this.fire("audio_fade", { from: f, to: t, ms: Math.round(durationMs) })
  }

  /** The engine jumps an in-flight fade to its target when it pauses. */
  private snapFade(): void {
    if (this.fadeState) {
      this.volume = this.fadeState.to
      this.fadeState = null
    }
  }

  isPlaying(): boolean {
    return this.playing
  }

  isLoaded(): boolean {
    return this.loaded
  }

  resetToStart(): void {
    // A fresh or preloaded native voice already sits at 0 or at its trim point;
    // seeking would rebuild the decoder and lose the trim start.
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
