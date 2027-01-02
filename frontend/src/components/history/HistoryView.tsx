import { ChartNoAxesColumn } from "lucide-react"
import { ViewHeader } from "@/components/layout/ViewHeader"
import { playHistory } from "@/mix/play"
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { Nothing } from "@/components/ui/Nothing"
import { api } from "@/lib/api"
import { usePlayerStore } from "@/stores/playerStore"
import { formatDuration } from "@/lib/utils"
import { displayArtist } from "@/lib/displayArtist"
import { groupByDay, heardLittle, playTime, withNewest } from "@/lib/historyGroups"
import { onPlaysChanged } from "@/lib/playsChanged"
import { useSlow } from "@/lib/useSlow"
import { onPressKeys } from "@/lib/pressKeys"
import { useListWindow } from "@/lib/listWindow"
import { AlbumArt } from "@/components/songs/AlbumArt"
import { ColumnPicker } from "@/components/songs/ColumnPicker"
import { columnsWithoutRoom } from "@/components/songs/columnFit"
import { getColumn, type ColumnDef } from "@/components/songs/columns"
import { useListWidth } from "@/components/songs/useListWidth"
import { useLearnt } from "@/stores/soughtStore"
import { useColumnStore } from "@/stores/columnStore"
import { usePhone } from "@/lib/phone"
import { Skeleton } from "@/components/ui/skeleton"
import { Equalizer } from "@/components/ui/Equalizer"
import { menuProps } from "@/components/menu/menuProps"
import { MoreButton } from "@/components/menu/MoreButton"
import { useMenu } from "@/stores/menuStore"
import { songsTarget } from "@/components/menu/targets"
import type { HistoryEntry, HistoryPage } from "@/types/history"
import { LookingBack } from "./LookingBack"

const PAGE = 50
const DAY_HEIGHT = 36
const ROW_HEIGHT = 52
/** What a line has beside the chosen columns: the cover, a title that can be read, the time and the menu. */
const LINE_REST = 420
const GAP = 12
/** "1:02 of 3:20" */
const DURATION = 96
/** the time it was played, the menu and what is between them */
const HEADS_END = 72 + 28 + 2 * GAP
const widthOf = (col: ColumnDef) => col.defaultWidth ?? 100

/** The chosen columns there is room for, and the others. */
function useColumns(width: number | null) {
  const { order, hidden } = useColumnStore((s) => s.getConfig("history"))
  const phone = usePhone()
  return useMemo(() => {
    const chosen = phone ? [] : order.filter((id) => id !== "index" && id !== "title" && !hidden.includes(id)).map(getColumn)
    const noRoom = width === null ? [] : columnsWithoutRoom(chosen.map((col) => ({ id: col.id, width: widthOf(col) + GAP })), width - LINE_REST)
    return { columns: chosen.filter((col) => !noRoom.includes(col.id)), noRoom, phone }
  }, [order, hidden, phone, width])
}

/** The days and their plays as one list, so that only the lines near the view are drawn. */
type Line = { day: string } | { entry: HistoryEntry }

export function HistoryView() {
  const [back, setBack] = useState(false)
  return back ? <LookingBack onBack={() => setBack(false)} /> : <Plays onLookBack={() => setBack(true)} />
}

function Plays({ onLookBack }: { onLookBack: () => void }) {
  const [read, setEntries] = useState<HistoryEntry[]>([])
  const known = useLearnt(useMemo(() => read.map((e) => e.song), [read]))
  const entries = useMemo(() => read.map((e, at) => (known[at] === e.song ? e : { ...e, song: known[at] })), [read, known])
  const [nextBefore, setNextBefore] = useState<number | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const loadingRef = useRef(false)

  const fetchPage = useCallback((before: number | null) => {
    if (loadingRef.current) return
    loadingRef.current = true
    const qs = `limit=${PAGE}${before !== null ? `&before=${before}` : ""}`
    void api.get<HistoryPage>(`/history?${qs}`)
      .then((page) => {
        setEntries((prev) => (before === null ? page.data : [...prev, ...page.data]))
        setNextBefore(page.meta.next_before !== null && page.data.length >= PAGE ? page.meta.next_before : null)
        setError(null)
      })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : "Could not load history"))
      .finally(() => {
        loadingRef.current = false
        setLoading(false)
      })
  }, [])

  // a page asked for by hand or by scrolling says it is coming; the first one is waiting from the start
  const load = useCallback((before: number | null) => {
    setLoading(true)
    fetchPage(before)
  }, [fetchPage])

  // read again after the menu has changed songs
  const revision = useMenu((s) => s.revision)
  useEffect(() => {
    fetchPage(null)
  }, [fetchPage, revision])

  // what is played while the page is open joins it at the top
  const listRef = useRef<HTMLDivElement>(null)
  const placeRef = useRef<{ top: number; height: number } | null>(null)
  useEffect(() => {
    let alive = true
    const refresh = async () => {
      try {
        const page = await api.get<HistoryPage>(`/history?limit=${PAGE}`)
        if (!alive) return
        const list = listRef.current
        const box = list?.closest<HTMLElement>("[data-scroll-main]")
        placeRef.current = list && box ? { top: box.scrollTop, height: list.offsetHeight } : null
        setEntries((prev) => withNewest(prev, page.data))
        setError(null)
      } catch {
        // what is on the page stays; the next play asks again
      }
    }
    const stop = onPlaysChanged(() => void refresh())
    return () => {
      alive = false
      stop()
    }
  }, [])

  // lines that came in above must not move the ones being read
  useLayoutEffect(() => {
    const place = placeRef.current
    const list = listRef.current
    placeRef.current = null
    const box = list?.closest<HTMLElement>("[data-scroll-main]")
    if (!place || !list || !box || place.top <= 0) return
    const grown = list.offsetHeight - place.height
    if (grown > 0) box.scrollTop = place.top + grown
  }, [entries])

  const [widthRef, width] = useListWidth()
  const { columns, noRoom, phone } = useColumns(width)
  const more = columns.filter((col) => col.id !== "duration")

  const waits = loading && entries.length === 0
  const slow = useSlow(waits, 400)

  const [sentinel, setSentinel] = useState<HTMLDivElement | null>(null)
  const lines: Line[] = groupByDay(entries).flatMap((group) => [
    { day: group.label },
    ...group.entries.map((entry) => ({ entry })),
  ])
  const { start, before, after, items, scroller } = useListWindow({
    count: lines.length,
    estimateSize: (i) => ("day" in lines[i] ? DAY_HEIGHT : ROW_HEIGHT),
    getItemKey: (i) => {
      const line = lines[i]
      return "day" in line ? line.day : line.entry.play_event_id
    },
  })

  // the next page when the end comes near
  useEffect(() => {
    if (!sentinel || !scroller || nextBefore === null) return
    const obs = new IntersectionObserver(
      (hits) => {
        if (hits.some((h) => h.isIntersecting)) load(nextBefore)
      },
      { root: scroller, rootMargin: "0px 0px 600px 0px" },
    )
    obs.observe(sentinel)
    return () => obs.disconnect()
  }, [sentinel, scroller, nextBefore, load])

  // every play, also the ones on pages not loaded yet
  const play = (how: { at?: number; shuffle?: boolean }) =>
    void playHistory(entries.map((e) => e.song), nextBefore, how)
  const playFrom = (entry: HistoryEntry) => play({ at: entries.indexOf(entry) })
  // the last play stands in front, older ones farther away
  const songs = known
  const places = useMemo(() => new Map(entries.map((e, at) => [e, at])), [entries])

  return (
    <div className="pb-4">
      <ViewHeader
        title="History"
        count={entries.length > 0 ? `${entries.length}${nextBefore !== null ? "+" : ""} ${entries.length === 1 ? "play" : "plays"}` : waits ? "\u00a0" : undefined}
        onPlay={entries.length > 0 ? () => play({}) : undefined}
        onShuffle={entries.length > 0 ? () => play({ shuffle: true }) : undefined}
        shelf={{ songs, onPlay: (_, at) => play({ at }) }}
        pending={waits}
        tools={
          entries.length > 0 && (
            <>
              <button type="button" className="tool" title="What you listened to in a year or a month" onClick={onLookBack}>
                <ChartNoAxesColumn className="h-4 w-4" aria-hidden="true" />
                <span className="head-word">Looking back</span>
              </button>
              {!phone && <ColumnPicker columnContext="history" noRoom={noRoom} />}
            </>
          )
        }
        roomy
      />

      <div ref={widthRef} className="px-4 md:px-6">
      {error && entries.length === 0 ? (
        <Nothing place={{ kind: "unreadable", what: "history" }} onAction={() => load(null)} />
      ) : entries.length === 0 && !loading ? (
        <Nothing place={{ kind: "history" }} />
      ) : (
        <div ref={listRef} style={{ overflowAnchor: "none" }} data-waiting={waits || undefined}>
          <div ref={start}>
            <div style={{ height: before }} aria-hidden="true" />
            {items.map(({ index, key }) => {
              const line = lines[index]
              return "day" in line ? (
                <h2 key={key} className="shelf-line sec-title flex items-end px-2 pb-1.5" style={{ height: DAY_HEIGHT }}>
                  <span className="flex-1">{line.day}</span>
                  {index === 0 && more.length > 0 && (
                    <span className="history-heads" aria-hidden="true" style={{ paddingRight: HEADS_END + (columns.length > more.length ? DURATION + GAP : 0) }}>
                      {more.map((col) => <span key={col.id} style={{ width: widthOf(col) }}>{col.label}</span>)}
                    </span>
                  )}
                </h2>
              ) : (
                <HistoryRow key={key} entry={line.entry} at={places.get(line.entry)!} columns={columns} onPlay={playFrom} />
              )
            })}
            <div style={{ height: after }} aria-hidden="true" />
          </div>
          {slow && <GrayPlays />}
          {error && <p className="text-[13px] text-[var(--danger)] px-2">{error}</p>}
          <div ref={setSentinel} className="h-px" />
          {nextBefore !== null && (
            <button
              onClick={() => load(nextBefore)}
              disabled={loading}
              className="mx-2 mt-1 px-3 py-1.5 rounded-full text-[13px] text-[var(--text-2)] hover:text-[var(--text)] transition-colors duration-150 disabled:opacity-40"
              style={{ background: "var(--fill-soft)", boxShadow: "inset 0 0 0 1px var(--hair)" }}
            >
              {loading ? "Loading..." : "Load more"}
            </button>
          )}
        </div>
      )}
      </div>
    </div>
  )
}

/** A day and its plays that are still on their way, as high as the real ones. */
function GrayPlays() {
  return (
    <div aria-hidden="true">
      <div className="shelf-line flex items-end px-2 pb-2.5" style={{ height: DAY_HEIGHT }}>
        <Skeleton className="h-3.5 w-20" />
      </div>
      {Array.from({ length: 12 }, (_, i) => (
        <div key={i} data-gray className="shelf-line flex items-center gap-3 px-2" style={{ height: ROW_HEIGHT }}>
          <Skeleton className="h-10 w-10 flex-none rounded-sm" />
          <div className="flex-1 space-y-2">
            <Skeleton className="h-3 w-48 max-w-full" />
            <Skeleton className="h-3 w-32 max-w-full" />
          </div>
          <Skeleton className="h-3 w-[72px] flex-none" />
        </div>
      ))}
    </div>
  )
}

// Row presentation mirrors the QueuePanel queue row (art, title/artist, tabular times).
function HistoryRow({ entry, at, columns, onPlay }: { entry: HistoryEntry; at: number; columns: ColumnDef[]; onPlay: (e: HistoryEntry) => void }) {
  const { song } = entry
  const isCurrentlyPlaying = usePlayerStore((s) => s.isPlaying && s.currentSong?.id === song.id)
  const target = () => songsTarget([song], { play: () => onPlay(entry) })
  const menu = menuProps(target)
  return (
    <div
      role="button"
      tabIndex={0}
      data-at={at}
      className="shelf-line group has-more flex h-[52px] items-center gap-3 px-2 rounded-[10px] transition-colors cursor-pointer select-none hover:bg-[var(--fill-soft)]"
      onClick={() => onPlay(entry)}
      {...menu}
      onKeyDown={(e) => {
        menu.onKeyDown(e)
        onPressKeys(e, () => onPlay(entry))
      }}
    >
      <AlbumArt song={song} size="sm" className="flex-shrink-0 rounded-sm" />
      <div className="flex-1 min-w-0">
        <p className="text-[13px] text-[var(--text)] truncate leading-tight">{song.title}</p>
        <p className="text-[13px] text-[var(--text-2)] truncate">{displayArtist(song)}</p>
      </div>
      {isCurrentlyPlaying && <Equalizer playing />}
      {columns.map((col) => col.id === "duration" ? null : (
        <div key={col.id} className="flex-none truncate text-[13px] text-[var(--text-2)]" style={{ width: widthOf(col) }}>
          {col.render(song, { isCurrentSong: false, isCurrentlyPlaying, index: at, onPlay: () => onPlay(entry), artistShown: true })}
        </div>
      ))}
      {columns.some((col) => col.id === "duration") && (
        <span className="text-[13px] text-[var(--text-3)] tabular-nums flex-shrink-0 min-w-24 text-right">
          {heardLittle(entry) && `${formatDuration(entry.listened_ms / 1000)} of `}
          {formatDuration(song.duration)}
        </span>
      )}
      <span className="text-[13px] text-[var(--text-2)] tabular-nums whitespace-nowrap flex-shrink-0 w-[72px] text-right">
        {playTime(entry.started_at)}
      </span>
      <MoreButton target={target} label={`More for ${song.title}`} />
    </div>
  )
}
