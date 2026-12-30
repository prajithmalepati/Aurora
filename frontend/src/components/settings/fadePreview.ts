/* "Listen": the last seconds of one song into the next, with the fade as it is set. Its own two players: the queue stays. */
import { usePlayerStore } from "@/stores/playerStore"
import type { CrossfadeCurve } from "@/stores/settingsStore"
import type { Song } from "@/types"
import { fadeAt } from "@/lib/fadeCurves"
import { streamUrl } from "@/lib/songSource"

/** seconds heard before the fade starts and after it has ended */
export const AROUND = 3

interface Watcher {
  /** seconds from the start of what is heard */
  onTime: (t: number) => void
  onEnd: (failed: boolean) => void
}

function player(song: Song, at: number): Promise<HTMLAudioElement> {
  // an add-on song has no address of its own yet, and fails as any song that cannot play
  const audio = new Audio(streamUrl(song) ?? "")
  audio.preload = "auto"
  audio.volume = 0
  return new Promise((resolve, reject) => {
    const late = window.setTimeout(() => reject(new Error("too slow")), 8000)
    audio.addEventListener("error", () => reject(new Error("cannot play")), { once: true })
    audio.addEventListener("loadedmetadata", () => {
      if (at > 0) audio.currentTime = Math.max(0, Math.min(at, audio.duration - 0.5))
      audio.addEventListener("canplay", () => {
        window.clearTimeout(late)
        resolve(audio)
      }, { once: true })
    }, { once: true })
  })
}

/** Starts at once and returns the function that stops it. `fade` is read all the time, so a change is heard. */
export function listen(from: Song, to: Song, fade: () => { seconds: number; curve: CrossfadeCurve }, watcher: Watcher): () => void {
  const { isPlaying, togglePlay } = usePlayerStore.getState()
  const seconds = fade().seconds
  let players: HTMLAudioElement[] = []
  let frame = 0
  let over = false
  let resume = isPlaying
  if (isPlaying) togglePlay()

  const stop = (failed = false) => {
    if (over) return
    over = true
    cancelAnimationFrame(frame)
    forget()
    for (const p of players) {
      p.pause()
      p.removeAttribute("src")
      p.load()
    }
    if (resume && !usePlayerStore.getState().isPlaying) usePlayerStore.getState().togglePlay()
    watcher.onEnd(failed)
  }
  // play pressed in the meantime: the queue goes on, this ends
  const forget = usePlayerStore.subscribe((s, was) => {
    if (s.isPlaying && !was.isPlaying) {
      resume = false
      stop()
    }
  })

  const end = from.end_time_ms ? from.end_time_ms / 1000 : (from.duration ?? 0)
  const run = async () => {
    const [a, b] = await Promise.all([player(from, end - seconds - AROUND), player(to, (to.start_time_ms ?? 0) / 1000)])
    players = [a, b]
    if (over) return players.forEach((p) => p.pause())
    await a.play()
    const start = performance.now()
    let joined = false
    const tick = () => {
      if (over) return
      const t = (performance.now() - start) / 1000
      const { curve } = fade()
      const part = (t - AROUND) / seconds
      const [out, into] = fadeAt(curve, part)
      const { volume } = usePlayerStore.getState()
      // a song that has just begun, or is about to be left, does not start or stop with a click
      const edge = Math.min(1, t / 0.25, Math.max(0, (seconds + AROUND * 2 - t) / 0.8))
      a.volume = Math.max(0, Math.min(1, out * volume * edge))
      b.volume = Math.max(0, Math.min(1, into * volume * edge))
      if (!joined && part >= (curve === "lagged" ? 0.5 : 0)) {
        joined = true
        void b.play().catch(() => stop(true))
      }
      watcher.onTime(t)
      if (t >= seconds + AROUND * 2) stop()
      else frame = requestAnimationFrame(tick)
    }
    tick()
  }
  run().catch(() => stop(true))
  return () => stop()
}
