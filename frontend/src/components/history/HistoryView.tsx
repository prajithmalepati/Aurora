import { useCallback, useEffect, useRef, useState } from "react"
import { History as HistoryIcon } from "lucide-react"
import { api } from "@/lib/api"
import { usePlayerStore } from "@/stores/playerStore"
import { formatDuration } from "@/lib/utils"
import { displayArtist } from "@/lib/displayArtist"
import { groupByDay, playTime } from "@/lib/historyGroups"
import { AlbumArt } from "@/components/songs/AlbumArt"
import { Equalizer } from "@/components/ui/Equalizer"
import type { HistoryEntry, HistoryPage } from "@/types/history"

const PAGE = 50

export function HistoryView() {
  const [entries, setEntries] = useState<HistoryEntry[]>([])
  const [nextBefore, setNextBefore] = useState<number | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const loadingRef = useRef(false)
  const sentinelRef = useRef<HTMLDivElement>(null)

  const load = useCallback(async (before: number | null) => {
    if (loadingRef.current) return
    loadingRef.current = true
    setLoading(true)
    try {
      const qs = `limit=${PAGE}${before !== null ? `&before=${before}` : ""}`
      const page = await api.get<HistoryPage>(`/history?${qs}`)
      setEntries((prev) => (before === null ? page.data : [...prev, ...page.data]))
      setNextBefore(page.meta.next_before !== null && page.data.length >= PAGE ? page.meta.next_before : null)
      setError(null)
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load history")
    } finally {
      loadingRef.current = false
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load(null)
  }, [load])

  // Infinite scroll: load the next page when the sentinel scrolls into view
  useEffect(() => {
    const el = sentinelRef.current
    if (!el || nextBefore === null || typeof IntersectionObserver === "undefined") return
    const obs = new IntersectionObserver((hits) => {
      if (hits.some((h) => h.isIntersecting)) void load(nextBefore)
    })
    obs.observe(el)
    return () => obs.disconnect()
  }, [nextBefore, load])

  const playFrom = (entry: HistoryEntry) => {
    usePlayerStore.getState().playSong(entry.song, entries.map((e) => e.song))
  }

  const groups = groupByDay(entries)

  return (
    <div className="p-4 sm:px-10 sm:pt-8 sm:pb-6 max-w-[1800px] mx-auto">
      <div className="flex items-center justify-between mb-6">
        <h1 className="font-display text-[28px] leading-none tracking-tight text-[var(--aurora-text)]">
          History
        </h1>
        {entries.length > 0 && (
          <span className="label-micro text-[var(--aurora-text-secondary)]">
            {entries.length}{nextBefore !== null ? "+" : ""} {entries.length === 1 ? "play" : "plays"}
          </span>
        )}
      </div>

      {error && entries.length === 0 ? (
        <p className="text-[13px] text-[var(--aurora-danger)]">{error}</p>
      ) : entries.length === 0 && !loading ? (
        <div className="flex flex-col items-center justify-center py-24 gap-3 text-center">
          <HistoryIcon className="h-8 w-8 text-[var(--aurora-text-tertiary)] opacity-40" strokeWidth={1.5} />
          <p className="font-display-italic text-[15px] text-[var(--aurora-text-tertiary)]">
            Songs you listen to will appear here
          </p>
          <p className="text-[11px] text-[var(--aurora-text-tertiary)] max-w-[320px]">
            A play counts once a track of at least 30 seconds has been heard for half its length, or 4 minutes.
          </p>
        </div>
      ) : (
        <div className="max-w-[900px]">
          {groups.map((group) => (
            <section key={group.label} className="mb-5">
              <p className="label-micro text-[var(--aurora-text-tertiary)] mb-2 px-2">{group.label}</p>
              <div className="flex flex-col gap-0.5">
                {group.entries.map((entry) => (
                  <HistoryRow key={entry.play_event_id} entry={entry} onPlay={playFrom} />
                ))}
              </div>
            </section>
          ))}
          {error && <p className="text-[12px] text-[var(--aurora-danger)] px-2">{error}</p>}
          <div ref={sentinelRef} className="h-px" />
          {nextBefore !== null && (
            <button
              onClick={() => void load(nextBefore)}
              disabled={loading}
              className="mx-2 mt-1 px-3 py-1.5 rounded-full text-[12px] text-[var(--aurora-text-secondary)] hover:text-[var(--aurora-text)] transition-colors duration-150 disabled:opacity-40"
              style={{ background: "var(--aurora-surface)", boxShadow: "inset 0 0 0 1px var(--aurora-rim)" }}
            >
              {loading ? "Loading..." : "Load more"}
            </button>
          )}
        </div>
      )}
    </div>
  )
}

// Row presentation mirrors the QueuePanel queue row (art, title/artist, tabular times).
function HistoryRow({ entry, onPlay }: { entry: HistoryEntry; onPlay: (e: HistoryEntry) => void }) {
  const { song } = entry
  const isCurrentlyPlaying = usePlayerStore((s) => s.isPlaying && s.currentSong?.id === song.id)
  return (
    <div
      role="button"
      tabIndex={0}
      className="group flex items-center gap-3 px-2 py-1.5 rounded-md transition-colors cursor-pointer select-none hover:bg-white/[0.03] active:bg-white/[0.03] focus-visible:outline focus-visible:outline-1 focus-visible:outline-[var(--aurora-accent-interactive)]"
      onClick={() => onPlay(entry)}
      onKeyDown={(e) => {
        if (e.key === "Enter") onPlay(entry)
      }}
    >
      <AlbumArt song={song} size="sm" className="flex-shrink-0 rounded-sm" />
      <div className="flex-1 min-w-0">
        <p className="text-[13px] text-[var(--aurora-text)] truncate leading-tight">{song.title}</p>
        <p className="text-[10px] text-[var(--aurora-text-secondary)] truncate">{displayArtist(song)}</p>
      </div>
      {isCurrentlyPlaying && <Equalizer playing />}
      <span className="hidden sm:block text-[10px] text-[var(--aurora-text-tertiary)] tabular-nums flex-shrink-0 w-10 text-right">
        {formatDuration(song.duration)}
      </span>
      <span className="text-[11px] text-[var(--aurora-text-secondary)] tabular-nums flex-shrink-0 w-11 text-right">
        {playTime(entry.started_at)}
      </span>
    </div>
  )
}
