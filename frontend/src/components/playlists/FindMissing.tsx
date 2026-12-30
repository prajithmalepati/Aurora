import { useOutside } from "@/stores/outsideStore"
import { findAll, stopFinding, useFindingNow, type Finding } from "@/stores/findingStore"
import { standIn } from "@/lib/playlistQueue"
import { clockTime } from "@/lib/utils"
import type { WaitingSong } from "@/types"
import "@/components/kept/kept.css"

const count = (n: number) => n.toLocaleString()

function wordsOf(finding: Finding | null, found: number, all: number): string {
  if (finding?.stage === "running") return `Looking on YouTube: ${count(finding.done)} of ${count(finding.total)}`
  if (finding?.stage === "resting") {
    const at = clockTime(new Date((finding.until ?? 0) * 1000))
    return `YouTube refuses more searches for now, after ${count(finding.done)} of ${count(finding.total)}. Aurora goes on at ${at}.`
  }
  if (found) return `${count(found)} of ${count(all)} missing songs found on YouTube`
  return all === 1 ? "1 song is not in your library" : `${count(all)} songs are not in your library`
}

/** Above a playlist that waits for songs: how many YouTube has, and what looks for all of them. */
export function FindMissing({ playlistId, rows, source }: { playlistId: number; rows: WaitingSong[]; source: string }) {
  const last = useFindingNow()
  useOutside((s) => s.known)
  const finding = last?.playlist_id === playlistId ? last : null
  const goesOn = finding?.stage === "running" || finding?.stage === "resting"
  const found = rows.filter((row) => row.outside && standIn(row, source) !== "absent").length
  if (!goesOn && found === rows.length) return null
  return (
    <div className="flex min-h-[52px] items-center gap-3 px-4 text-[13px] text-[var(--text-2)]" data-find-missing={finding?.stage ?? "idle"}>
      <p className="min-w-0" role="status">{wordsOf(finding, found, rows.length)}</p>
      {finding?.stage === "running" && <progress className="kept-bar flex-none" value={finding.done} max={finding.total} aria-label="Songs looked for on YouTube" />}
      {goesOn
        ? <button type="button" className="btn-quiet btn-sm flex-none" onClick={() => void stopFinding()}>Stop</button>
        : <button type="button" className="btn-sec btn-sm flex-none" onClick={() => void findAll(playlistId, source)}>Find on YouTube</button>}
    </div>
  )
}
