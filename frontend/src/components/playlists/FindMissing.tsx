import { findAll, stopFinding, useFindingNow, type Finding } from "@/stores/findingStore"
import { comesWithAurora } from "@/lib/songSource"
import { clockTime } from "@/lib/utils"
import type { PlaylistSong } from "@/types"
import "@/components/kept/kept.css"

const count = (n: number) => n.toLocaleString()

function wordsOf(finding: Finding | null, open: number, all: number): string {
  if (finding?.stage === "running") return `Looking on YouTube: ${count(finding.done)} of ${count(finding.total)}`
  if (finding?.stage === "resting") {
    const at = clockTime(new Date((finding.until ?? 0) * 1000))
    return `YouTube refuses more searches for now, after ${count(finding.done)} of ${count(finding.total)}. Aurora goes on at ${at}.`
  }
  const play = all === 1 ? "1 song plays from YouTube." : `${count(all)} songs play from YouTube.`
  return open === all ? `${play} Covers come when they are looked up.` : `${play} ${count(open)} ${open === 1 ? "was" : "were"} not looked up yet.`
}

/** Above a playlist with songs that play from YouTube: how many are still to be looked up, and what does it for all of them. */
export function FindMissing({ playlistId, songs, source }: { playlistId: number; songs: PlaylistSong[]; source: string }) {
  const last = useFindingNow()
  const finding = last?.playlist_id === playlistId ? last : null
  const goesOn = finding?.stage === "running" || finding?.stage === "resting"
  const all = songs.filter((s) => comesWithAurora(s.source))
  const open = all.filter((s) => !s.artwork_url && !s.missing).length
  if (!goesOn && !open) return null
  return (
    <div className="flex min-h-[52px] items-center gap-3 px-4 text-[13px] text-[var(--text-2)]" data-find-missing={finding?.stage ?? "idle"}>
      <p className="min-w-0" role="status">{wordsOf(finding, open, all.length)}</p>
      {finding?.stage === "running" && <progress className="kept-bar flex-none" value={finding.done} max={finding.total} aria-label="Songs looked for on YouTube" />}
      {goesOn
        ? <button type="button" className="btn-quiet btn-sm flex-none" onClick={() => void stopFinding()}>Stop</button>
        : <button type="button" className="btn-sec btn-sm flex-none" onClick={() => void findAll(playlistId, source)}>Look all up</button>}
    </div>
  )
}
