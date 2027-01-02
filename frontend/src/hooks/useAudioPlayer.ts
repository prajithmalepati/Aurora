import { useEffect, useRef, useCallback } from "react"
import { fadeAt, fadeThatFits } from '@/lib/fadeCurves'
import { usePlayerStore } from "@/stores/playerStore"
import { cutsAreUsed, isPlayable, isPreviewing, loopsCurrentSong, songAfter } from "@/stores/playerStore"
import { useSettingsStore } from "@/stores/settingsStore"
import type { CrossfadeCurve } from "@/stores/settingsStore"
import { usePlaylistStore } from "@/stores/playlistStore"
import { toast } from "@/lib/toast"
import { getBaseUrl, withToken, api } from "@/lib/api"
import { createPlaybackEngine, unlockAudioOutput } from "@/lib/engines/howlerEngine"
import { buildPlaybackErrorHint, missingFileHint } from "@/lib/playbackErrorHints"
import { createListenTracker, type ListenTracker } from "@/lib/listenTracker"
import { playsChanged } from "@/lib/playsChanged"
import { listenReport, type PlayReportBody } from "@/lib/reportListen"
import { fetchContinuationSongs } from "@/lib/continuation"
import { goOnSimilar } from "@/lib/similar"
import { onAndroid } from "@/lib/android"
import { useAndroidPlayer } from "@/hooks/useAndroidPlayer"
import { serverFault, sourceFault } from "@/lib/serverFault"
import { askAhead } from "@/lib/askAhead"
import { askSingers } from "@/lib/askSingers"

import { heardFrom } from "@/lib/shellMedia"
import { comesWithAurora, sourceName, sourceOf, streamUrl } from "@/lib/songSource"
import { pauseWithoutDevice } from "@/lib/soundDevice"
import { isHere } from "@/stores/keptStore"
import { useAddonStore } from "@/stores/addonStore"
import { useServerStore } from "@/stores/serverStore"
import type { PlaybackEngine, PlaybackFailure, PlaybackSource } from "@/types/playback"
import type { Song } from "@/types"
import { stored } from "@/lib/storage"

/** A listen is written down from here on, counted as a play or not. */
const HEARD_MS = 3000
/** A server's song that broke off is asked for again after this. */
const RETRY_MS = 5000
/** A song that plays this long is not just being skipped past. */
const SETTLED_S = 2
/** A song that stands still this long while it should play waits for its sound. */
const DRY_MS = 600
/** So late, the next song has missed a part of its fade. */
const LATE_MS = 500
/** It gets another such try once it has played this far past the last one. */
const RETRY_PAST_S = 10

/** The reporter of one play instance, bound to exactly one engine. It posts
 *  only what is more than it has posted before, and ignores network errors (a
 *  later post of the same listen carries the same news). reset() starts the
 *  next instance on the same engine (repeat-one loop). The server holds one row
 *  per listen and counts it once, however often it is told. */
export function createPlayReport(
  post: (path: string, body: unknown) => Promise<unknown>,
  song?: Song | null,
) {
  let sent = 0
  return {
    report(songId: string, body: PlayReportBody) {
      const report = body.listened_ms > sent && listenReport(Number(songId), song, body)
      if (!report) return
      sent = body.listened_ms
      post(...report).then(playsChanged).catch(() => {})
    },
    reset() { sent = 0 },
    /** Has the server heard of this listen? */
    get begun() { return sent > 0 },
  }
}

/** Listening span for the threshold: the trimmed span when the user respects
 *  playlist trims, else the song's duration (null when unknown). */
function listenSpanSec(
  song: Song | null | undefined,
): { durationSec: number | null; trackSec: number | null; trimmed: boolean } {
  const full = song?.duration && song.duration > 0 ? song.duration : null
  // Unknown duration: the server counts at 4 minutes, so must we
  if (full === null) return { durationSec: null, trackSec: null, trimmed: false }
  const { respectTrims } = useSettingsStore.getState()
  const start = respectTrims ? (song?.start_time_ms ?? 0) / 1000 : 0
  const endMs = respectTrims ? song?.end_time_ms ?? 0 : 0
  const end = endMs > 0 ? Math.min(endMs / 1000, full) : full
  const span = Math.max(0, end - start)
  const trimmed = Math.abs(span - full) > 0.5
  return { durationSec: span, trackSec: full, trimmed }
}

/** Per-engine listening state: one play instance at a time. */
interface ListenState {
  tracker: ListenTracker
  startedAt: number | null
  /** Read the position of the sounding engine: count it, and report a new stage. */
  tick: (positionSec: number) => void
  /** Report all that was heard of a listen the server already knows. */
  flush: () => void
  /** Start a new play instance on the same engine (repeat-one loop). */
  rearm: () => void
  /** The play instance is over; the next play event starts another. */
  finish: () => void
  /** The second this listen was last asked for anew at, after it broke off. */
  retriedAt: number | null
}

/** Build the PlaybackSource for a library song. URL resolution lives here —
 *  engines receive a fully resolved URL and never construct API paths. */
function streamSource(
  songId: string,
  filePath: string | null | undefined,
  gapless = false,
): PlaybackSource {
  const ext = filePath?.split(".").pop()?.toLowerCase()
  return {
    url: withToken(`${getBaseUrl()}/api/songs/${songId}/stream`),
    format: ext,
    gapless,
    // Lets the native engine (when enabled) open the library file by id
    songId,
    local: !!filePath,
  }
}

/** Its sound comes through the sidecar from elsewhere, at an address that is known: a song of the user's server, or
 *  of a source that comes with Aurora. */
const isStreamed = (song: Song) => sourceOf(song.source).kind === "server" || comesWithAurora(song.source)

/** A song whose address is known without asking: a file, or a streamed one. */
function readySource(songId: string, song: Song, gapless = false): PlaybackSource | null {
  if (song.file_path) return streamSource(songId, song.file_path, gapless)
  if (comesWithAurora(song.source)) return { url: streamUrl(song)!, format: song.file_format ?? "mp3", gapless }
  if (!isStreamed(song)) return null
  // the address has no ending, so the engine is told the format; it reads the real one from the answer
  return { url: streamUrl(song)!, format: song.file_format ?? "mp3", gapless, songId, local: isHere(song.id) }
}

/** What is left of a fade in that should have begun at `due`: a song that comes late is not faded in over silence. */
function fadeLeft(fadeMs: number, due: number): number {
  const late = performance.now() - due
  return late < LATE_MS ? fadeMs : Math.max(250, fadeMs - late)
}

interface EngineFailure extends PlaybackFailure {
  format?: string
  bothFailed?: boolean
}

/** Say why a song could not be played: a file that is not there or cannot be
 *  opened is named as such, whatever the audio engine made of it. */
async function reportFailure(
  songId: string,
  song: Song | null | undefined,
  failure: EngineFailure,
  context: "load" | "play",
) {
  const lead = context === "load" ? "Failed to load" : "Playback error for"
  const fmt = failure.format ?? song?.file_format ?? "unknown"
  let hint = buildPlaybackErrorHint(failure.code, fmt, context, failure.bothFailed, failure.reason)
  if (song?.file_path) {
    // eslint-disable-next-line aurora/one-door -- the song may come from an addon, and its address says all that is needed
    const res = await fetch(streamSource(songId, song.file_path).url, {
      headers: { Range: "bytes=0-0" },
    }).catch(() => null)
    if (res?.status === 404) hint = missingFileHint(song.file_path)
  }
  toast.error(`${lead} "${song?.title ?? "Unknown song"}"${hint}`)
}

/** A server that does not answer is named, in one message however many of its songs fail. */
async function reportServerFailure(songId: string, song: Song, failure: EngineFailure, context: "load" | "play") {
  const name = sourceName(song.source, useAddonStore.getState().addons, useServerStore.getState().servers)!
  if (comesWithAurora(song.source)) {
    const { id } = sourceOf(song.source) as { id: string }
    const off = useAddonStore.getState().addons.some((a) => a.id === id && !a.enabled)
    const why = off ? null : await sourceFault(streamUrl(song)!)
    toast.error(
      off ? `${name} is switched off in Settings, Connections` : `Could not play "${song.title}". ${why ?? "It may be gone, or your connection is down."}`,
      { id: "server-fault" },
    )
    if (!off) askAhead(song, { again: true })
    return
  }
  const fault = await serverFault(streamUrl(song)!, name)
  if (fault) toast.error(fault, { id: "server-fault" })
  else void reportFailure(songId, song, failure, context)
}

function useWindowPlayer() {
  const engineRef = useRef<PlaybackEngine | null>(null)
  // Holds the outgoing engine being faded out — cleanup passes it here instead of stopping
  const prevEngineRef = useRef<PlaybackEngine | null>(null)
  // Title of the outgoing song (for crossfade indicator)
  const prevTitleRef = useRef<string | null>(null)
  const prevSpanRef = useRef<number | null>(null)
  /** What an engine was last told, for one that is still loading: true to play, false to wait. */
  const toldToPlayRef = useRef(new WeakMap<PlaybackEngine, boolean>())
  // Outgoing engine while a crossfade is in flight — the pause/resume effect
  // must reach it (prevEngineRef is already nulled by then)
  const fadingOutRef = useRef<PlaybackEngine | null>(null)
  // Engines that have made a sound: only out of one of these is there something to fade
  const heardRef = useRef(new WeakSet<PlaybackEngine>())
  // Pending delayed start of the incoming engine (lagged curve) — cleared on
  // transition cleanup so a skip during the delay can't start a ghost engine
  const laggedStartTimerRef = useRef<number | null>(null)
  // Preloaded next song's engine — created ~5s before song end to eliminate silence gap
  const nextEngineRef = useRef<{ engine: PlaybackEngine; songId: string } | null>(null)
  // Tracks whether the preloaded engine has finished loading (fully decoded, ready to play)
  const preloadReadyRef = useRef<boolean>(false)
  const intervalRef = useRef<number | null>(null)
  const xfadeIntervalRef = useRef<number | null>(null) // equal-power crossfade interval
  // Cleanup timeout for tick-path crossfade old-engine stop/unload (overlap/linear/lagged)
  const tickFadeCleanupRef = useRef<number | null>(null)
  // Cleanup timeout for startPlayback fade-completion (overlap/linear/lagged curves)
  const fadeCompletionTimerRef = useRef<number | null>(null)
  const currentSongRef = useRef<string | null>(null)
  /** Runs for a moment after a jump, while the engine may still name the place before it. */
  const seekingRef = useRef<number | null>(null)
  // Collects all engines from rapid transitions that need cleanup
  const staleEnginesRef = useRef<PlaybackEngine[]>([])
  // Songs of the user's server that failed one after the other
  const serverFailsRef = useRef(0)
  // The engine that was told before it loaded where its song goes on
  const placedRef = useRef<PlaybackEngine | null>(null)
  // The engine of a song that failed: Play starts the song anew
  const deadEngineRef = useRef<PlaybackEngine | null>(null)
  // The engine of a broken-off song that waits to be asked for again; `due` once the wait is over
  const retryRef = useRef<{ engine: PlaybackEngine; due: boolean; run: () => void } | null>(null)
  // Listen tracking per engine instance (threshold-based play counting)
  const listenRef = useRef(new WeakMap<PlaybackEngine, ListenState>())

  const currentSong = usePlayerStore((state) => state.currentSong)
  const songStarts = usePlayerStore((state) => state.songStarts)
  const isPlaying = usePlayerStore((state) => state.isPlaying)
  const volume = usePlayerStore((state) => state.volume)
  const replaygainMode = useSettingsStore((state) => state.replaygainMode)
  const updateSeek = usePlayerStore((state) => state.updateSeek)
  const setDuration = usePlayerStore((state) => state.setDuration)
  const next = usePlayerStore((state) => state.next)

  /** Compute output volume with ReplayGain applied.
   *  Returns a value clamped to [0, 1]. */
  function resolveVolume(): number {
    const vol = usePlayerStore.getState().volume
    const rgMode = useSettingsStore.getState().replaygainMode
    if (rgMode === "off") return vol

    const song = usePlayerStore.getState().currentSong
    let gainDb: number | null | undefined = null

    if (rgMode === "track") {
      gainDb = song?.replaygain_track_gain
    } else if (rgMode === "album") {
      // Prefer album gain, fall back to track gain if album is missing
      gainDb = song?.replaygain_album_gain ?? song?.replaygain_track_gain
    }

    if (gainDb == null) return vol

    const gain = Math.pow(10, gainDb / 20)
    return Math.max(0, Math.min(1, vol * gain))
  }

  /** An armed "end of track" sleep timer: the current track is the last one. */
  function sleepAtTrackEnd(): boolean {
    return usePlayerStore.getState().sleepTimer?.mode === "end-of-track"
  }

  function resolveXfade(): {
    enabled: boolean
    duration: number
    curve: CrossfadeCurve
  } {
    const { queuePlaylistId } = usePlayerStore.getState()
    const settings = useSettingsStore.getState()
    if (queuePlaylistId) {
      const playlist = usePlaylistStore.getState().playlists.find((p) => p.id === queuePlaylistId)
      if (playlist && playlist.crossfade_enabled !== null && playlist.crossfade_enabled !== undefined) {
        return {
          enabled: playlist.crossfade_enabled === 1,
          duration: Math.max(1, Math.min(12, playlist.crossfade_duration_s ?? settings.crossfadeDuration)),
          curve: (playlist.crossfade_enabled === 1 && playlist.crossfade_curve) || settings.crossfadeCurve,
        }
      }
    }
    return {
      // a trim is tried to hear its first second
      enabled: settings.crossfadeEnabled && !isPreviewing(usePlayerStore.getState()),
      duration: settings.crossfadeDuration,
      curve: settings.crossfadeCurve,
    }
  }

  /** Run post-load initialization (set duration, seek to start_time_ms).
   *  Called from both the load event and after promoting a preloaded engine. */
  function initEngineAfterLoad(engine: PlaybackEngine) {
    setDuration(engine.duration())
    if (placedRef.current === engine) {
      placedRef.current = null
      usePlayerStore.setState({ broughtBack: null })
      // the other engine took over before the song was there, and starts at 0
      const { seek } = usePlayerStore.getState()
      if (Math.abs(engine.position() - seek) > 1) engine.seek(seek)
      return
    }
    const song = usePlayerStore.getState().currentSong
    if (cutsAreUsed() && song?.start_time_ms && song.start_time_ms > 0) {
      engine.seek(song.start_time_ms / 1000)
    }
  }

  /** The song brought back when Aurora starts goes on where it was; one that was at its end starts over. Told before
   *  it has loaded: Play may be pressed by then, and the song would start at 0 and jump. */
  function goOnWhereItWas(engine: PlaybackEngine, songId: string) {
    const { broughtBack, currentSong: song, seek } = usePlayerStore.getState()
    if (broughtBack === null) return
    if (!song || String(song.id) !== songId || broughtBack !== song.id) {
      usePlayerStore.setState({ broughtBack: null })
      return
    }
    const trims = cutsAreUsed()
    const start = (trims && song.start_time_ms ? song.start_time_ms : 0) / 1000
    const end = trims && song.end_time_ms ? song.end_time_ms / 1000 : song.duration || Infinity
    const at = seek > start && seek < end - 1 ? seek : start
    placedRef.current = engine
    engine.seek(at)
    updateSeek(at)
  }

  function stopClock() {
    if (intervalRef.current) window.clearTimeout(intervalRef.current)
    intervalRef.current = null
  }

  /** The end of a crossfade, whether it ran its time or broke off: the one place that says so. A fade that ran its time
   *  names the engine it faded out, and does nothing where another fade has begun since. */
  function endCrossfade(outgoing?: PlaybackEngine) {
    if (outgoing && fadingOutRef.current !== outgoing) return
    fadingOutRef.current = null
    if (xfadeIntervalRef.current) window.clearInterval(xfadeIntervalRef.current)
    for (const timer of [laggedStartTimerRef, tickFadeCleanupRef, fadeCompletionTimerRef]) {
      if (timer.current) window.clearTimeout(timer.current)
      timer.current = null
    }
    xfadeIntervalRef.current = null
    const player = usePlayerStore.getState()
    if (player.isCrossfading) player.setCrossfading(false)
  }

  /** With "Keep playing", other songs follow the last one of the queue. */
  function keepsPlaying(): boolean {
    const player = usePlayerStore.getState()
    if (player.queueIndex < player.queue.length - 1 || player.repeatMode === "all" || isPreviewing(player)) return false
    return useSettingsStore.getState().continuePlayback
  }

  /** On from a song that has played to its end, or to its cut. */
  function goOn() {
    if (!keepsPlaying()) return next()
    const { queue, currentSong: ended, songStarts: starts } = usePlayerStore.getState()
    void goOnSimilar(queue).then(async (similar) => {
      const songs = similar ? [] : await fetchContinuationSongs(queue)
      const now = usePlayerStore.getState()
      // The user may have picked another song while this ran
      if (now.currentSong?.id !== ended?.id || now.songStarts !== starts) return
      // songs added meanwhile come first, and need no others
      if (songs.length && now.queueIndex >= now.queue.length - 1) {
        now.extendQueue([], songs)
        if (now.isPlaying) toast(`Continuing with ${songs.length} ${songs.length === 1 ? "song" : "songs"} from your library`, { duration: 3000 })
      }
      // paused meanwhile, it stays paused: next() would play
      if (now.isPlaying) next()
    })
  }

  /** Passed over after a moment, unless it was paused or started anew by then. */
  function songFailed(engine: PlaybackEngine, song: Song, failure: EngineFailure, context: "load" | "play") {
    deadEngineRef.current = engine
    stopClock()
    const player = usePlayerStore.getState()
    player.setIsBuffering(false)
    // a song brought back at the start, or one failing while paused, is no news
    if (!player.isPlaying) return
    const served = isStreamed(song)
    void (served ? reportServerFailure : reportFailure)(String(song.id), song, failure, context)
    // Two that fail in a row stop the playing: a server that is gone would otherwise run through the queue
    if (served && ++serverFailsRef.current >= 2) {
      serverFailsRef.current = 0
      player.togglePlay()
      return
    }
    setTimeout(() => {
      if (engineRef.current !== engine || !usePlayerStore.getState().isPlaying) return
      // what follows a song from YouTube may still be on its way
      if (served) goOn()
      else usePlayerStore.getState().next()
    }, 1500)
  }

  /** The listening state of one play instance of the song. */
  function newListen(songId: string): ListenState {
    const { currentSong, queue } = usePlayerStore.getState()
    const bound = currentSong && String(currentSong.id) === songId ? currentSong : null
    // the one that fades in may not be the current song yet
    const reporter = createPlayReport(api.post.bind(api), bound ?? queue.find((song) => String(song.id) === songId))
    const span = listenSpanSec(bound)
    const listen: ListenState = {
      tracker: createListenTracker({ durationSec: span.durationSec, trackSec: span.trackSec }),
      startedAt: null,
      retriedAt: null,
      tick: (positionSec) => {
        const crossed = listen.tracker.onTick(positionSec, Date.now())
        if (crossed || (!reporter.begun && listen.tracker.listenedMs >= HEARD_MS)) send()
      },
      flush: () => {
        if (reporter.begun) send()
      },
      rearm: () => {
        listen.flush()
        listen.retriedAt = null
        listen.tracker.reset()
        // A loop that only seeks back fires no play event: it starts now
        listen.startedAt = Math.floor(Date.now() / 1000)
        reporter.reset()
      },
      finish: () => {
        listen.flush()
        listen.retriedAt = null
        listen.tracker.reset()
        listen.startedAt = null
        reporter.reset()
      },
    }
    function send() {
      reporter.report(songId, {
        started_at: listen.startedAt ?? Math.floor(Date.now() / 1000),
        listened_ms: Math.round(listen.tracker.listenedMs),
        ...(span.trimmed && span.durationSec !== null ? { span_s: span.durationSec } : {}),
      })
    }
    return listen
  }

  /** A server's song that breaks off is asked for once more from the same second, in a moment and without a word.
   *  Not again until it has played well past there, so one that always breaks off cannot go round. */
  function askOnceMore(failed: PlaybackEngine, songId: string, song: Song, listen: ListenState): boolean {
    const at = usePlayerStore.getState().seek
    if (listen.retriedAt !== null && at < listen.retriedAt + RETRY_PAST_S) return false
    listen.retriedAt = at
    for (const ev of ["buffering", "play", "pause", "end", "load", "loaderror", "playerror"] as const) failed.off(ev)
    failed.unload()
    if (intervalRef.current) {
      window.clearTimeout(intervalRef.current)
      intervalRef.current = null
    }
    listen.flush()
    usePlayerStore.getState().setIsBuffering(usePlayerStore.getState().isPlaying)

    const run = () => {
      retryRef.current = null
      if (engineRef.current !== failed) return
      const again = createPlaybackEngine()
      bindEngineHandlers(again, songId, listen)
      again.on("load", () => {
        if (engineRef.current !== again) return
        // where it broke off, or where the seek bar was put since
        again.seek(usePlayerStore.getState().seek)
        listen.tracker.onSeek()
        if (!usePlayerStore.getState().isPlaying) return
        again.setVolume(resolveVolume())
        again.play()
      })
      engineRef.current = again
      again.load(readySource(songId, song)!)
    }
    retryRef.current = { engine: failed, due: false, run }
    window.setTimeout(() => {
      const waiting = retryRef.current
      if (waiting?.engine !== failed) return
      // paused meanwhile: Play asks then
      if (usePlayerStore.getState().isPlaying) waiting.run()
      else waiting.due = true
    }, RETRY_MS)
    return true
  }

  /** Attach all event handlers (play, pause, end, load, errors, buffering) to an
   *  engine. Used for both newly created and promoted preloaded engines. */
  function bindEngineHandlers(engine: PlaybackEngine, songId: string, carried?: ListenState) {
    const listen = carried ?? newListen(songId)
    listenRef.current.set(engine, listen)

    engine.on("buffering", (buffering) => {
      usePlayerStore.getState().setIsBuffering(buffering)
    })

    engine.on("play", () => {
      heardRef.current.add(engine)
      if (engineRef.current === engine && usePlayerStore.getState().joinsLater) usePlayerStore.setState({ joinsLater: false })
      heardFrom(songId, engine.fromShell?.() ?? false)
      serverFailsRef.current = 0
      // Listening is reported from the tick (after 3 s, and at the threshold).
      // play fires on every start and resume: only reset the timing baseline.
      if (listen.startedAt === null) {
        listen.startedAt = Math.floor(Date.now() / 1000)
        // Fire-and-forget "now playing" for connected scrobblers (no-op otherwise)
        if (engineRef.current === engine) {
          if (Number(songId) > 0) api.post("/playback/now-playing", { song_id: Number(songId) }).catch(() => {})
        }
      }
      listen.tracker.onPlay(Date.now())

      if (intervalRef.current) window.clearTimeout(intervalRef.current)

      let debugTickCount = 0
      let stoodAt = -1
      let stoodSince = 0
      const tick = () => {
        // the sound of a streamed song may come slower than it plays
        const playing = usePlayerStore.getState().currentSong
        if (engineRef.current === engine && playing && isStreamed(playing)) {
          const at = engine.position()
          if (at !== stoodAt) stoodSince = performance.now()
          stoodAt = at
          const dry = performance.now() - stoodSince > DRY_MS
          if (dry !== usePlayerStore.getState().isBuffering) usePlayerStore.getState().setIsBuffering(dry)
        }
        if (seekingRef.current === null && engineRef.current && engineRef.current.isLoaded()) {
          const seekSec = engineRef.current.position()
          updateSeek(seekSec)

          // Count listening only on the active engine.
          // (During a crossfade the outgoing engine stops accruing here.)
          if (engineRef.current === engine) listen.tick(seekSec)

          // Listening-pass heartbeat (~5s) — position/volume/playing of the live engine
          if (stored("aurora-debug-audio") && ++debugTickCount % 20 === 0) {
            console.log("[audio] heartbeat", {
              song: usePlayerStore.getState().currentSong?.id,
              pos: +seekSec.toFixed(1), dur: +engineRef.current.duration().toFixed(1),
              vol: +engineRef.current.getVolume().toFixed(2),
              playing: engineRef.current.isPlaying(),
            })
          }

          // Trim-out as effective end (Apple Music "Stop Time" convention),
          // only when the user wants trims respected
          const song = usePlayerStore.getState().currentSong
          const trimEndSec =
            cutsAreUsed() && song?.end_time_ms && song.end_time_ms > 0
              ? Math.min(song.end_time_ms / 1000, engineRef.current.duration() || Infinity)
              : null

          // End-time enforcement (playlist trim) — backstop hard advance
          if (trimEndSec !== null && seekSec >= trimEndSec) {
            const { repeatMode } = usePlayerStore.getState()
            if (loopsCurrentSong(usePlayerStore.getState()) && !sleepAtTrackEnd()) {
              const startSec = (song?.start_time_ms ?? 0) / 1000
              engineRef.current?.seek(startSec)
              updateSeek(startSec)
              // Each loop is a new play instance
              if (engineRef.current) listenRef.current.get(engineRef.current)?.rearm()
              // Keep the single tick chain alive: the loop goes on playing
              intervalRef.current = window.setTimeout(tick, 250)
            } else {
              const { queue: tq, queueIndex: tqi } = usePlayerStore.getState()
              const willAdvance =
                !sleepAtTrackEnd() && (repeatMode === "all" || tqi < tq.length - 1)
              // Same race as the crossfade trigger below: when the song will
              // change, the live engine's natural end must not fire a second
              // next() before the effect strips its handlers. When it will NOT
              // change (queue end, sleep timer), next() only pauses: keep the
              // handlers so a later resume still ticks and ends normally.
              if (willAdvance && engineRef.current) {
                for (const ev of ["buffering", "play", "pause", "end", "load", "loaderror", "playerror"] as const) {
                  engineRef.current.off(ev)
                }
              }
              const goesOn = !willAdvance && !sleepAtTrackEnd() && keepsPlaying()
              if (!goesOn) next()
              // next() only paused at the end of the queue. No `end` event
              // fires at a trim point, so finish the play here and rewind:
              // playing the song again is then a new, whole listen.
              if (repeatMode === "none" && tqi >= tq.length - 1) {
                listen.finish()
                engine.pause()
                engine.seek((song?.start_time_ms ?? 0) / 1000)
              }
              // silent by now: the songs that follow take a moment to come
              if (goesOn) goOn()
            }
            return
          }

          // Crossfade early trigger — fires at crossfadeDuration seconds
          // before the EFFECTIVE end (trim-out if set, else file end).
          // Only when something follows: at the end of a non-repeating queue the
          // last song plays to its natural end (and queue-end continuation runs there).
          const { enabled: xEnabled, duration: xWanted, curve: xCurve } = resolveXfade()
          const { queue: q, queueIndex: qi, repeatMode: rm } = usePlayerStore.getState()
          const follower = loopsCurrentSong(usePlayerStore.getState()) ? song : (q[qi + 1] ?? q[0])
          const xDuration = fadeThatFits(xWanted, listenSpanSec(song).durationSec, listenSpanSec(follower).durationSec)
          const hasFollower = !sleepAtTrackEnd() && (rm !== "none" || qi < q.length - 1)
          // an add-on song's address is not at hand for a second copy: it starts over at its end instead
          const unfadeable = loopsCurrentSong(usePlayerStore.getState()) && !!song && !readySource(String(song.id), song)
          if (xEnabled && hasFollower && !unfadeable) {
            const engineDuration = engineRef.current.duration()
            const effectiveEnd = trimEndSec ?? (engineDuration > 0 ? engineDuration : 0)
            if (effectiveEnd > 0) {
              const triggerPoint = Math.max(0, effectiveEnd - xDuration)
              if (seekSec >= triggerPoint) {
                if (intervalRef.current) { window.clearTimeout(intervalRef.current); intervalRef.current = null }

                if (loopsCurrentSong(usePlayerStore.getState())) {
                  // Repeat-one crossfade: start new instance of same song, fade out old
                  const song = usePlayerStore.getState().currentSong
                  const songId = song ? String(song.id) : null
                  if (!song || !songId) return

                  const newEngine = createPlaybackEngine()
                  const targetVol = resolveVolume()
                  const fadeDurationMs = xDuration * 1000
                  const oldEngine = engineRef.current

                  listen.finish()

                  // The old engine is silenced before the handoff.
                  // Strip all event handlers from the old engine so its natural
                  // `end` event cannot trigger the repeat-one preload promotion
                  // path (which would create a second orphaned engine).
                  for (const ev of ["buffering", "play", "pause", "end", "load", "loaderror", "playerror"] as const) {
                    oldEngine.off(ev)
                  }

                  // Clear preload refs — the tick path is now the authority for
                  // this song transition. A stale same-song preload must not be
                  // promoted by any late-arriving end handler.
                  if (nextEngineRef.current) {
                    nextEngineRef.current.engine.unload()
                    nextEngineRef.current = null
                    preloadReadyRef.current = false
                  }

                  // Clear any in-flight tick-path fade cleanup from a prior cycle
                  if (tickFadeCleanupRef.current) {
                    window.clearTimeout(tickFadeCleanupRef.current)
                    tickFadeCleanupRef.current = null
                  }

                  bindEngineHandlers(newEngine, songId)
                  newEngine.load(readySource(songId, song, true)!)
                  engineRef.current = newEngine
                  fadingOutRef.current = oldEngine

                  if (xCurve === 'overlap') {
                    newEngine.setVolume(targetVol); newEngine.play()
                    usePlayerStore.getState().setCrossfading(true, song.title ?? undefined)
                    tickFadeCleanupRef.current = window.setTimeout(() => {
                      oldEngine.fade(oldEngine.getVolume(), 0, 250)
                      tickFadeCleanupRef.current = window.setTimeout(() => {
                        tickFadeCleanupRef.current = null
                        oldEngine.stop(); oldEngine.unload()
                        endCrossfade(oldEngine)
                      }, 250)
                    }, fadeDurationMs)
                  } else if (xCurve === 'equalpower') {
                    newEngine.setVolume(0); newEngine.play()
                    const prevVol = oldEngine.getVolume()
                    const startEq = performance.now()
                    usePlayerStore.getState().setCrossfading(true, song.title ?? undefined)
                    const eqInterval = setInterval(() => {
                      const t = Math.min(1, (performance.now() - startEq) / fadeDurationMs)
                      const [out, into] = fadeAt('equalpower', t)
                      newEngine.setVolume(into * resolveVolume())
                      if (oldEngine.isPlaying()) oldEngine.setVolume(out * prevVol)
                      if (t >= 1) {
                        clearInterval(eqInterval)
                        xfadeIntervalRef.current = null
                        oldEngine.stop(); oldEngine.unload()
                        endCrossfade(oldEngine)
                      }
                    }, 33)
                    xfadeIntervalRef.current = eqInterval as unknown as number
                  } else if (xCurve === 'lagged') {
                    newEngine.setVolume(0)
                    const startFadeIn = () => { newEngine.off("play", startFadeIn); newEngine.fade(0, targetVol, fadeDurationMs / 2) }
                    newEngine.on("play", startFadeIn)
                    laggedStartTimerRef.current = window.setTimeout(() => {
                      laggedStartTimerRef.current = null
                      if (engineRef.current !== newEngine) return
                      if (newEngine.isPlaying()) return
                      if (!usePlayerStore.getState().isPlaying) {
                        newEngine.off("play", startFadeIn); newEngine.setVolume(targetVol); return
                      }
                      newEngine.play()
                    }, fadeDurationMs / 2)
                    oldEngine.fade(oldEngine.getVolume(), 0, fadeDurationMs)
                    usePlayerStore.getState().setCrossfading(true, song.title ?? undefined, true)
                    tickFadeCleanupRef.current = window.setTimeout(() => {
                      tickFadeCleanupRef.current = null
                      oldEngine.stop(); oldEngine.unload()
                      endCrossfade(oldEngine)
                    }, fadeDurationMs)
                  } else {
                    // Linear: engine-native fade, deferred to play event (PLAYLOCK TRAP)
                    newEngine.setVolume(0)
                    const startFadeIn = () => { newEngine.off("play", startFadeIn); newEngine.fade(0, targetVol, fadeDurationMs) }
                    newEngine.on("play", startFadeIn)
                    newEngine.play()
                    oldEngine.fade(oldEngine.getVolume(), 0, fadeDurationMs)
                    usePlayerStore.getState().setCrossfading(true, song.title ?? undefined)
                    tickFadeCleanupRef.current = window.setTimeout(() => {
                      tickFadeCleanupRef.current = null
                      oldEngine.stop(); oldEngine.unload()
                      endCrossfade(oldEngine)
                    }, fadeDurationMs)
                  }
                } else {
                  // Neutralize old engine's event handlers before calling next().
                  // Without this, the old engine's natural `end` event can fire
                  // between next() and the React effect that strips handlers.
                  // The stale-engine guard (engineRef.current !== engine) passes
                  // because the effect hasn't run yet, so the end handler reads
                  // the *updated* queueIndex from next() and calls next() again
                  // — double-advance.  With 3 s crossfade the end lands only
                  // ~3 s after the trigger; a late tick or slow render lets the
                  // race through.  With 6 s the window is large enough that
                  // React always wins, which is why the bug manifests at 3 s
                  // but not at 6 s.
                  for (const ev of ["buffering", "play", "pause", "end", "load", "loaderror", "playerror"] as const) {
                    engine.off(ev)
                  }
                  next()
                }
                return
              }
            }
          }

          if (engineRef.current === engine) {
            const player = usePlayerStore.getState()
            if (seekSec >= SETTLED_S) askAhead(songAfter(player), { next: true })
            // it sounds, so it is found and its cover known
            if (player.currentSong && !player.currentSong.artwork_url) askAhead(player.currentSong)
            if (seekSec >= SETTLED_S) askSingers(player.currentSong)
          }
          // Pre-buffer next song when within 5 seconds of end (B4 fix)
          preloadNextIfNeeded(seekSec)
        }
        intervalRef.current = window.setTimeout(tick, 250)
      }
      intervalRef.current = window.setTimeout(tick, 250)
    })

    engine.on("pause", () => {
      // the app may be closed while paused: what was heard is already on record
      listen.flush()
      stopClock()
    })

    engine.on("devicelost", ({ atPlay }) => {
      const current = engineRef.current
      const outgoing = fadingOutRef.current
      if (!current || (engine !== current && engine !== outgoing)) return
      // Play goes on with the new song alone
      outgoing?.stop()
      outgoing?.unload()
      fadingOutRef.current = null
      if (!usePlayerStore.getState().isPlaying) return
      listenRef.current.get(current)?.flush()
      stopClock()
      if (engine === current) updateSeek(engine.position())
      pauseWithoutDevice(atPlay)
    })

    engine.on("end", () => {
      // Stale-engine guard: if a newer engine has taken over (e.g. tick-triggered
      // repeat-one crossfade fired first), this end event belongs to an old engine
      // and must no-op to prevent a song that is heard twice.
      if (engineRef.current !== engine) {
        if (stored("aurora-debug-audio")) {
          console.log("[audio] stale end ignored", { engine: songId, current: usePlayerStore.getState().currentSong?.id })
        }
        return
      }
      if (intervalRef.current) {
        window.clearTimeout(intervalRef.current)
        intervalRef.current = null
      }
      listen.finish()
      // An armed "end of track" sleep timer stops here: no loop, no
      // continuation (next() pauses and clears the timer)
      if (sleepAtTrackEnd()) {
        next()
        return
      }
      const { repeatMode, currentSong: song } = usePlayerStore.getState()
      if (stored("aurora-debug-audio")) {
        console.log("[audio] natural end", { song: song?.id, repeat: repeatMode })
      }
      if (loopsCurrentSong(usePlayerStore.getState())) {
        const { respectTrims } = useSettingsStore.getState()
        const startSec = respectTrims ? (song?.start_time_ms ?? 0) / 1000 : 0
        const songId = song ? String(song.id) : null
        // Try gapless: promote preloaded same-song engine
        const preloadedEngine = nextEngineRef.current
        if (songId && preloadedEngine?.songId === songId && preloadReadyRef.current) {
          const newEngine = preloadedEngine.engine
          nextEngineRef.current = null
          preloadReadyRef.current = false
          bindEngineHandlers(newEngine, songId)
          initEngineAfterLoad(newEngine)
          engineRef.current = newEngine
          newEngine.setVolume(resolveVolume())
          newEngine.seek(startSec)
          newEngine.play()
          updateSeek(startSec)
          // Stop old engine after new one is playing
          engine.stop()
          engine.unload()
        } else {
          // No preload available — fall back to seek+play (small gap).
          // A new play instance: re-arm the tracker and the fire-once
          // reporter so every loop can count (F1).
          listen.rearm()
          engine.seek(startSec)
          engine.play()
          updateSeek(startSec)
        }
      } else {
        goOn()
      }
    })

    engine.on("load", () => {
      if (engineRef.current === engine) initEngineAfterLoad(engine)
    })

    for (const [event, context] of [["loaderror", "load"], ["playerror", "play"]] as const) {
      engine.on(event, (error) => {
        const failure = error as EngineFailure
        console.error(`[Aurora] ${event} song ${songId}:`, failure)
        const song = usePlayerStore.getState().currentSong
        if (!song || String(song.id) !== songId || engineRef.current !== engine || deadEngineRef.current === engine) return
        const served = isStreamed(song)
        if (served && heardRef.current.has(engine) && askOnceMore(engine, songId, song, listen)) return
        songFailed(engine, song, failure, context)
      })
    }
  }

  /** Create a preload engine for the next song and store in nextEngineRef.
   *  Replaces stale preloads when queue order changes (shuffle, etc.).
   *  Attaches load/loaderror so preloadReadyRef stays accurate. */
  function preloadNextIfNeeded(currentSeekSec: number) {
    const curDuration = engineRef.current?.duration()
    if (!curDuration || curDuration <= 0) return
    const curSong = usePlayerStore.getState().currentSong
    const { respectTrims } = useSettingsStore.getState()
    const effectiveEnd =
      respectTrims && curSong?.end_time_ms && curSong.end_time_ms > 0
        ? Math.min(curSong.end_time_ms / 1000, curDuration)
        : curDuration
    // Preload in last 5 seconds (or last 80% for songs ≤ 5s) before effective end.
    const preloadWindow = Math.min(5, effectiveEnd * 0.8)
    if (currentSeekSec < effectiveEnd - preloadWindow) return

    const nextSong = songAfter(usePlayerStore.getState())
    const source = nextSong && readySource(String(nextSong.id), nextSong, true)
    if (!nextSong || !source) {
      // No next song — destroy any existing preload
      if (nextEngineRef.current) {
        nextEngineRef.current.engine.unload()
        nextEngineRef.current = null
        preloadReadyRef.current = false
      }
      return
    }

    const preId = String(nextSong.id)
    // Already preloaded the correct song
    if (nextEngineRef.current?.songId === preId) return

    // Destroy stale preload (wrong song due to shuffle / queue change)
    if (nextEngineRef.current) {
      nextEngineRef.current.engine.unload()
      nextEngineRef.current = null
      preloadReadyRef.current = false
    }

    const preEngine = createPlaybackEngine()
    preEngine.on("load", () => {
      preloadReadyRef.current = true
    })
    preEngine.on("loaderror", (error) => {
      const diag = error as { code: number | null; name: string; format?: string }
      console.error(`[Aurora] gapless preload failed song ${preId}: code=${diag.code} (${diag.name}) fmt=${diag.format ?? "unknown"}`)
      // a server is not asked again with every tick: the unready engine stays until the song is due
      if (isStreamed(nextSong)) {
        if (nextEngineRef.current?.engine === preEngine) preloadReadyRef.current = false
        return
      }
      if (nextEngineRef.current?.songId === preId) {
        nextEngineRef.current.engine.unload()
        nextEngineRef.current = null
        preloadReadyRef.current = false
      }
    })
    preEngine.load(source)
    nextEngineRef.current = { engine: preEngine, songId: preId }
  }

  // Unmount cleanup — stop everything that's still playing
  useEffect(() => {
    return () => {
      // Drain all stale engines from rapid transitions
      for (const stale of staleEnginesRef.current) {
        try { stale.stop(); stale.unload() } catch (e) { console.warn("[audio] stale engine cleanup failed", e) }
      }
      staleEnginesRef.current = []
      endCrossfade()
      if (engineRef.current) { engineRef.current.stop(); engineRef.current.unload() }
      if (prevEngineRef.current) { prevEngineRef.current.stop(); prevEngineRef.current.unload() }
      if (nextEngineRef.current) { nextEngineRef.current.engine.unload(); nextEngineRef.current = null; preloadReadyRef.current = false }
      if (intervalRef.current) window.clearTimeout(intervalRef.current)
    }
  }, [])

  // Song-change effect — fires when currentSong.id changes, or when the queue
  // moves to the same song again (songStarts).
  // Cleanup does NOT stop the outgoing engine; it hands it to prevEngineRef so
  // this effect's body can crossfade it instead of hard-cutting.
  useEffect(() => {
    const listens = listenRef.current
    if (intervalRef.current) {
      window.clearTimeout(intervalRef.current)
      intervalRef.current = null
    }

    // The previous effect's cleanup deposited the outgoing engine here
    const prev = prevEngineRef.current
    prevEngineRef.current = null

    // Neutralize the outgoing engine's handlers. Its natural `end` arrives
    // DURING the crossfade (trigger fires at duration - fade, so real end lands
    // ~fade-duration later, before fade-complete stop()) — if the handler stays
    // bound it calls next() a second time and yanks the incoming song away
    // mid-fade. Same for stale buffering/error handlers.
    if (prev) {
      for (const ev of ["buffering", "play", "pause", "end", "load", "loaderror", "playerror"] as const) {
        prev.off(ev)
      }
    }

    // Drain stale engines from rapid transitions — but never the deposited prev:
    // stopping it here would make prev.isPlaying() read false below and kill every
    // crossfade/gapless handoff. prev stays tracked for the NEXT drain, which
    // catches it if an interrupted fade leaks it mid-transition.
    for (const stale of staleEnginesRef.current) {
      if (stale === prev) continue
      try { stale.stop(); stale.unload() } catch (e) { console.warn("[audio] stale engine cleanup failed", e) }
    }
    staleEnginesRef.current = prev ? [prev] : []
    // Any earlier fade's outgoing engine was just drained (or finished on its
    // own timer) — this transition sets it again if it starts a new fade.
    fadingOutRef.current = null

    const { enabled, duration: wanted, curve } = resolveXfade()
    const duration = fadeThatFits(wanted, prevSpanRef.current, listenSpanSec(currentSong).durationSec)
    // A song skipped while it loads may say that it plays, and would be heard over the new one once it is there
    const crossfadeIn = enabled && !!prev && heardRef.current.has(prev) && prev.isPlaying()

    // Listening-pass diagnostics — enable with localStorage.setItem("aurora-debug-audio", "1")
    if (stored("aurora-debug-audio")) {
      console.log("[audio] transition", {
        to: currentSong?.id, title: currentSong?.title, crossfadeIn, curve, fadeS: duration,
        prevPlaying: prev?.isPlaying() ?? false, targetVol: resolveVolume(),
        repeat: usePlayerStore.getState().repeatMode, isPlaying: usePlayerStore.getState().isPlaying,
      })
    }

    if (!currentSong) {
      currentSongRef.current = null
      // Clear stale preloaded engine when queue ends
      if (nextEngineRef.current) {
        nextEngineRef.current.engine.unload()
        nextEngineRef.current = null
        preloadReadyRef.current = false
      }
      // Clean up the outgoing engine (no new song to transition to)
      if (prev) {
        prev.stop()
        prev.unload()
      }
      return
    }

    if (!isPlayable(currentSong)) {
      currentSongRef.current = null
      if (nextEngineRef.current) {
        nextEngineRef.current.engine.unload()
        nextEngineRef.current = null
        preloadReadyRef.current = false
      }
      if (prev) {
        prev.stop()
        prev.unload()
      }
      return
    }

    const songId = String(currentSong.id)
    currentSongRef.current = songId
    const ready = readySource(songId, currentSong)

    // --- Check for preloaded engine (gapless: only promote when fully decoded) ---
    const preloaded = nextEngineRef.current
    const preloadIsReady = preloadReadyRef.current
    let engine: PlaybackEngine

    if (preloaded && preloaded.songId === songId && preloadIsReady) {
      // Promote preloaded engine — fully decoded and ready for gapless transition
      engine = preloaded.engine
      nextEngineRef.current = null
      preloadReadyRef.current = false
      bindEngineHandlers(engine, songId)
      // The promoted engine is now the active one: the tick, pause/resume,
      // the play report and the end handler all key on engineRef.
      engineRef.current = engine
      // Run post-load init now (load already completed during preload)
      initEngineAfterLoad(engine)
      usePlayerStore.getState().setIsBuffering(false)
    } else {
      // Destroy stale or unready preload (wrong song, user skipped, load error, or not yet loaded)
      if (preloaded) {
        preloaded.engine.unload()
        nextEngineRef.current = null
        preloadReadyRef.current = false
      }

      engine = createPlaybackEngine()
      bindEngineHandlers(engine, songId)

      // Addon songs need async URL resolution; files and a server's songs load synchronously
      if (ready) {
        engine.load(ready)
        engineRef.current = engine
        goOnWhereItWas(engine, songId)
      } else {
        // The addon is asked for the address first.
        // load() emits buffering:true via the bound handler — reuse it for the resolve gap
        usePlayerStore.getState().setIsBuffering(true)
        engineRef.current = engine

        // Handle prev SYNCHRONOUSLY — don't defer to startPlayback.
        // During the resolve gap, the old song must be stopped (non-crossfade)
        // or kept reachable via fadingOutRef (crossfade) so pause can stop it.
        if (prev) {
          if (crossfadeIn) {
            // Keep prev reachable for the isPlaying effect during the resolve gap.
            // startPlayback will handle the actual fade once the new engine loads.
            fadingOutRef.current = prev
          } else {
            prev.stop()
            prev.unload()
          }
        }
        // Skipped on, possibly to this same song again (its id still matches)
        const superseded = () => currentSongRef.current !== songId || engineRef.current !== engine
        const doResolve = async () => {
          try {
            const res = await api.get<{ data: { type: string; url: string; expires_at?: string } }>(
              `/songs/${songId}/resolve`
            )
            // skipped while the addon was asked: nothing may start
            if (superseded()) return
            const { url, type } = res.data
            if (type === "local") {
              // Backend returned a local file path — use the stream endpoint
              engine.load(streamSource(songId, url))
            } else {
              // Stream URL from addon — with the format, as the address may have no ending
              const format = currentSong.file_format ?? undefined
              engine.load({ url, format })
            }
            goOnWhereItWas(engine, songId)
            // Start playback after load — engine.play() is a no-op before load
            startPlayback(engine)
          } catch (err) {
            console.error(`Addon resolve failed for song ${songId}:`, err)
            if (superseded()) return
            const song = usePlayerStore.getState().currentSong
            toast.error(`Failed to resolve stream for "${song?.title ?? "Unknown"}"`)
            usePlayerStore.getState().setIsBuffering(false)
            setTimeout(() => {
              if (!superseded()) {
                usePlayerStore.getState().next()
              }
            }, 1500)
          }
        }
        void doResolve()
      }
    }

    // --- Start playback / crossfade for the new engine ---
    // For local songs this runs synchronously; for addon songs it's called
    // from doResolve() after engine.load() completes (play() is a no-op before load).
    function startPlayback(engine: PlaybackEngine) {
      toldToPlayRef.current.set(engine, usePlayerStore.getState().isPlaying)
      if (usePlayerStore.getState().isPlaying) {
        unlockAudioOutput()

        // For non-crossfade gapless: reset the audio position to start
        // so the transition is sample-precise.
        if (!crossfadeIn) {
          engine.resetToStart()
        }

        if (crossfadeIn) {
          // crossfadeIn guarantees prev is non-null (derived from prev?.isPlaying())
          const outgoing = prev
          const fadeDurationMs = duration * 1000
          const targetVol = resolveVolume()
          const begun = performance.now()
          fadingOutRef.current = outgoing

          // Howler trap: on an already-loaded engine (promoted preload), play()
          // holds _playLock until the html5 play() promise resolves. volume()/
          // fade() calls made during the lock wait in Howler's action queue
          // until the song has begun (workOff), and are heard as one jump. So:
          // set volume BEFORE play(), and start fades on the engine's play
          // event (emitted after the lock clears).

          if (curve === 'overlap') {
            // Overlap: play both at full volume for the duration, then taper the
            // old one out over 250ms — a true hard cut sounds like a glitch
            engine.setVolume(targetVol)
            engine.play()
            usePlayerStore.getState().setCrossfading(true, prevTitleRef.current ?? undefined)
            fadeCompletionTimerRef.current = window.setTimeout(() => {
              outgoing.fade(outgoing.getVolume(), 0, 250)
              fadeCompletionTimerRef.current = window.setTimeout(() => {
                fadeCompletionTimerRef.current = null
                outgoing.stop()
                outgoing.unload()
                endCrossfade(outgoing)
              }, 250)
            }, fadeDurationMs)
          } else if (curve === 'equalpower') {
            engine.setVolume(0)
            engine.play()
            // Equal Power: the curve the Settings page draws
            const prevVol = outgoing.getVolume()
            const startTime = performance.now()
            usePlayerStore.getState().setCrossfading(true, prevTitleRef.current ?? undefined)

            const equalPowerInterval = setInterval(() => {
              const elapsed = performance.now() - startTime
              const t = Math.min(1, elapsed / fadeDurationMs)
              // Live target: a volume change during the fade must stick
              const [out, into] = fadeAt('equalpower', t)
              engine.setVolume(into * resolveVolume())
              if (outgoing.isPlaying()) outgoing.setVolume(out * prevVol)
              if (t >= 1) {
                clearInterval(equalPowerInterval)
                xfadeIntervalRef.current = null
                outgoing.stop()
                outgoing.unload()
                endCrossfade(outgoing)
              }
            }, 33) // ~30fps
            xfadeIntervalRef.current = equalPowerInterval as unknown as number
          } else if (curve === 'lagged') {
            // Lagged: outgoing fades to 0 over the full N (handled in the
            // `if (prev)` block below — it shares the linear fade-out path);
            // incoming stays parked for N/2, then plays and fades up over
            // the remaining N/2. See PLAYLOCK TRAP note: volume set before
            // play, fade started from the play event.
            engine.setVolume(0)
            const startFade = () => {
              engine.off("play", startFade)
              engine.fade(0, targetVol, fadeLeft(fadeDurationMs / 2, begun + fadeDurationMs / 2))
            }
            engine.on("play", startFade)
            laggedStartTimerRef.current = window.setTimeout(() => {
              laggedStartTimerRef.current = null
              // A newer transition replaced this engine — do nothing
              if (engineRef.current !== engine) return
              // Resume during the delay already started this engine via the
              // isPlaying effect — a second play() would spawn a second Howler
              // sound instance of the same file (double audio)
              if (engine.isPlaying()) return
              if (!usePlayerStore.getState().isPlaying) {
                // User paused during the delay: don't start. Park the engine at
                // target volume so resume (isPlaying effect) comes in audible.
                engine.off("play", startFade)
                engine.setVolume(targetVol)
                return
              }
              engine.play()
            }, fadeDurationMs / 2)
            usePlayerStore.getState().setCrossfading(true, prevTitleRef.current ?? undefined, true)
          } else {
            // Linear: engine-native fade, deferred to the play event (see Howler
            // trap note above — fade() during _playLock is silently dropped)
            engine.setVolume(0)
            const startFade = () => {
              engine.off("play", startFade)
              engine.fade(0, targetVol, fadeLeft(fadeDurationMs, begun))
            }
            engine.on("play", startFade)
            engine.play()
            usePlayerStore.getState().setCrossfading(true, prevTitleRef.current ?? undefined)
          }
        } else {
          engine.setVolume(resolveVolume())
          engine.play()
        }
      } else {
        engine.setVolume(resolveVolume())
      }

      // NOW handle the outgoing engine — after the new one is already playing.
      // The momentary overlap of two audio sources produces the gapless transition.
      if (prev) {
        if (crossfadeIn) {
          const fadeDurationMs = duration * 1000
          if (curve === 'overlap') {
            // Already handled above via setTimeout
            // prev continues at full volume until the timeout fires
          } else if (curve === 'equalpower') {
            // Already handled above via setInterval
            // prev volume is being manually ramped down
          } else {
            // Linear AND lagged: engine-native fade out over the full duration
            prev.fade(prev.getVolume(), 0, fadeDurationMs)
            fadeCompletionTimerRef.current = window.setTimeout(() => {
              fadeCompletionTimerRef.current = null
              prev.stop()
              prev.unload()
              endCrossfade(prev)
            }, fadeDurationMs)
          }
        } else {
          prev.stop()
          prev.unload()
        }
      }
    }

    // Start playback synchronously; addon songs call startPlayback from doResolve()
    if (ready) {
      startPlayback(engine)
    }

    return () => {
      // Repeat-one loops replace the active engine for this same song (the
      // tick-path crossfade and the gapless self-promote), so the live engine
      // may not be the one this effect created. Hand off whichever is live.
      const live = engineRef.current ?? engine
      // skipped or replaced: how much of it was heard
      listens.get(live)?.flush()
      // Hand off to prevEngineRef — DO NOT stop here, let the next body crossfade
      prevEngineRef.current = live
      prevTitleRef.current = currentSong?.title ?? null
      prevSpanRef.current = listenSpanSec(currentSong).durationSec
      engineRef.current = null
      // Also push into stale array so rapid transitions don't lose engines —
      // including this effect's original engine and any loop engine still
      // fading out, whose cleanup timers are cleared below
      for (const e of [live, engine, fadingOutRef.current]) {
        if (e && !staleEnginesRef.current.includes(e)) staleEnginesRef.current.push(e)
      }
      if (intervalRef.current) {
        window.clearTimeout(intervalRef.current)
        intervalRef.current = null
      }
      // a fade under way breaks off here: stopped, skipped, replaced, or its song did not load
      endCrossfade()
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps -- only another song or another start of it may start a player
  }, [currentSong?.id, songStarts])

  // Pause / resume
  useEffect(() => {
    if (!engineRef.current) return
    const told = toldToPlayRef.current
    if (isPlaying) {
      // a song that failed is started anew
      if (deadEngineRef.current === engineRef.current) {
        deadEngineRef.current = null
        serverFailsRef.current = 0
        usePlayerStore.setState((s) => ({ songStarts: s.songStarts + 1 }))
        return
      }
      // Unlock audio output before play — must happen in the leaf effect closest
      // to the user gesture: an effect higher up can miss the browser's activation window.
      unlockAudioOutput()
      // a broken-off song whose wait is over is asked for now; one still waiting will be
      if (retryRef.current?.engine === engineRef.current) {
        if (retryRef.current.due) retryRef.current.run()
        return
      }
      // An engine that is still loading plays as soon as it can, and must be told so once: startPlayback has done it
      // unless the song was paused then. One without a source yet (add-on resolve) waits for startPlayback.
      if (engineRef.current.isLoaded() || told.get(engineRef.current) === false) {
        told.set(engineRef.current, true)
        engineRef.current.play()
      }
      // Resume a mid-crossfade outgoing engine only if it's still audible —
      // pausing snaps Howler fades to their end value, so a faded-out engine
      // reads 0 here and stays stopped
      if (fadingOutRef.current && fadingOutRef.current.isLoaded() && fadingOutRef.current.getVolume() > 0.05) {
        fadingOutRef.current.play()
      }
    } else {
      if (retryRef.current?.engine === engineRef.current) usePlayerStore.getState().setIsBuffering(false)
      if (told.has(engineRef.current)) told.set(engineRef.current, false)
      engineRef.current.pause()
      fadingOutRef.current?.pause()
    }
  }, [isPlaying])

  // Resume AudioContext on tab/page return (alt-tab, minimize, workspace switch).
  // Browsers may suspend the AudioContext when the page is hidden; without this,
  // playback stutters or goes silent until the next user gesture triggers resume.
  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === "visible" && usePlayerStore.getState().isPlaying) {
        unlockAudioOutput()
      }
    }
    document.addEventListener("visibilitychange", onVisibility)
    return () => document.removeEventListener("visibilitychange", onVisibility)
  }, [])

  // Volume sync (includes ReplayGain)
  useEffect(() => {
    if (!engineRef.current) return
    engineRef.current.setVolume(resolveVolume())
    // Don't touch prevEngineRef — it's mid-fade
  }, [volume, replaygainMode])

  const seekTo = useCallback((seconds: number) => {
    if (seekingRef.current !== null) window.clearTimeout(seekingRef.current)
    usePlayerStore.getState().setSeek(seconds)
    if (engineRef.current) {
      engineRef.current.seek(seconds)
      // A seek is not listening: restart the tracker's timing baseline
      listenRef.current.get(engineRef.current)?.tracker.onSeek()
    }
    seekingRef.current = window.setTimeout(() => {
      seekingRef.current = null
    }, 200)
  }, [])

  return { seekTo }
}

/** A computer plays in the window's page; a phone hands the sound to Android's own player. */
export const useAudioPlayer = onAndroid ? useAndroidPlayer : useWindowPlayer
