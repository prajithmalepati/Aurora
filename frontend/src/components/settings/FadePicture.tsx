/* Two of the own songs, how loud each is while one runs into the other, and a way to hear it. */
import { useEffect, useMemo, useRef, useState } from "react"
import { Pause, Play } from "lucide-react"
import { AlbumArt } from "@/components/songs/AlbumArt"
import { api } from "@/lib/api"
import { toast } from "@/lib/toast"
import { isPlayable, usePlayerStore } from "@/stores/playerStore"
import { useSettingsStore, type CrossfadeCurve } from "@/stores/settingsStore"
import type { Song } from "@/types"
import { AROUND, listen } from "./fadePreview"
import { fadeAt } from "@/lib/fadeCurves"

const W = 496
const H = 112
/** how far the light runs on behind the round corners of the covers */
const UNDER = 20
const STEPS = 72

const fits = (s: Song | undefined): s is Song => !!s && isPlayable(s) && (s.duration ?? 0) > 30

/** What plays and what comes next; with nothing playing, two songs of the library with different covers. */
function useTwoSongs(): [Song, Song] | null {
  const current = usePlayerStore((s) => s.currentSong)
  const next = usePlayerStore((s) => s.queue[s.queueIndex + 1])
  const [others, setOthers] = useState<Song[]>([])
  const enough = fits(current ?? undefined) && fits(next)
  useEffect(() => {
    if (enough) return
    void api.get<{ data: Song[] }>("/songs?limit=60").then((r) => setOthers(r.data.filter(fits)), () => {})
  }, [enough])
  return useMemo(() => {
    if (fits(current ?? undefined) && fits(next)) return [current!, next]
    const art = (s: Song) => s.album_art_path || s.artwork_url
    const a = fits(current ?? undefined) ? current! : others.find(art)
    const b = others.find((s) => art(s) && a && s.id !== a.id && art(s) !== art(a))
    return a && b ? [a, b] : null
  }, [current, next, others])
}

function shapes(curve: CrossfadeCurve, seconds: number): { out: string; into: string; ticks: number[] } {
  const all = seconds + AROUND * 2
  const x = (t: number) => (t / all) * W
  const y = (v: number) => H - v * (H - 6)
  const top = (which: 0 | 1) =>
    Array.from({ length: STEPS + 1 }, (_, i) => `L${x(AROUND + (seconds * i) / STEPS).toFixed(1)} ${y(fadeAt(curve, i / STEPS)[which]).toFixed(1)}`).join("")
  return {
    out: `M${-UNDER} ${y(1)}${top(0)}`,
    into: `M${x(AROUND).toFixed(1)} ${y(fadeAt(curve, 0)[1])}${top(1)}L${W + UNDER} ${y(1)}`,
    ticks: Array.from({ length: all - 1 }, (_, i) => x(i + 1)),
  }
}

/** Without `seconds` and `curve`: the fade as it is set in Settings. */
export function FadePicture(own: { seconds?: number; curve?: CrossfadeCurve }) {
  const setSeconds = useSettingsStore((s) => s.crossfadeDuration)
  const setCurve = useSettingsStore((s) => s.crossfadeCurve)
  const seconds = own.seconds ?? setSeconds
  const curve = own.curve ?? setCurve
  const heard = useRef(curve)
  useEffect(() => void (heard.current = curve), [curve])
  const songs = useTwoSongs()
  const [stop, setStop] = useState<(() => void) | null>(null)
  const head = useRef<HTMLSpanElement>(null)
  const { out, into, ticks } = useMemo(() => shapes(curve, seconds), [curve, seconds])

  // a new length is another picture: what is heard ends, and the page being left ends it too
  useEffect(() => () => stop?.(), [stop, seconds])

  if (!songs) return null
  const [from, to] = songs
  const colour = (song: Song, other: string) => song.dominant_color ?? other
  const all = seconds + AROUND * 2

  const press = () => {
    if (stop) return stop()
    const end = listen(from, to, () => ({ seconds, curve: heard.current }), {
      onTime: (t) => {
        if (head.current) head.current.style.cssText = `opacity:1;left:${(t / all) * 100}%`
      },
      onEnd: (failed) => {
        if (head.current) head.current.style.cssText = ""
        setStop(null)
        if (failed) toast.error("These two songs could not be played")
      },
    })
    setStop(() => end)
  }

  return (
    <div className="fade" style={{ ["--from" as string]: colour(from, "var(--sky-1)"), ["--to" as string]: colour(to, "var(--sky-3)") }}>
      <div className="fade-field">
        <AlbumArt song={from} size="fill" className="fade-cover" />
        <div className="fade-time">
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true">
          <defs>
            <linearGradient id="fade-from" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stopColor="var(--a)" stopOpacity=".62" /><stop offset="1" stopColor="var(--a)" stopOpacity=".08" /></linearGradient>
            <linearGradient id="fade-to" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stopColor="var(--b)" stopOpacity=".62" /><stop offset="1" stopColor="var(--b)" stopOpacity=".08" /></linearGradient>
          </defs>
          <path d={`${out}V${H}H${-UNDER}Z`} fill="url(#fade-from)" />
          <path d={`${into}V${H}H${((AROUND / all) * W).toFixed(1)}Z`} fill="url(#fade-to)" />
          <path d={out} className="fade-line" stroke="var(--a)" />
          <path d={into} className="fade-line" stroke="var(--b)" />
          {ticks.map((x) => <line key={x} x1={x} x2={x} y1={H - 5} y2={H} className="fade-tick" />)}
        </svg>
        <span ref={head} className="fade-head" />
        </div>
        <AlbumArt song={to} size="fill" className="fade-cover" />
      </div>
      <div className="fade-names">
        <span>{from.title}</span>
        <button type="button" className="btn-sec btn-sm" onClick={press}>
          {stop ? <Pause className="h-3.5 w-3.5" fill="currentColor" aria-hidden="true" /> : <Play className="h-3.5 w-3.5" fill="currentColor" aria-hidden="true" />}
          {stop ? "Stop" : "Listen"}
        </button>
        <span>{to.title}</span>
      </div>
    </div>
  )
}
