import { Nothing } from "@/components/ui/Nothing"
import { SidePanel } from "@/components/ui/SidePanel"
import { usePlayerStore } from "@/stores/playerStore"
import type { Song } from "@/types"
import { formatDuration } from "@/lib/utils"
import { displayArtist } from "@/lib/displayArtist"
import { AlbumArt } from "@/components/songs/AlbumArt"
import { Equalizer } from "@/components/ui/Equalizer"
import { X, GripVertical, ListMusic, ChevronDown, ChevronUp, Trash2, Cloud, Moon } from "lucide-react"
import { motion, AnimatePresence } from "motion/react-sync"
import { useState, useCallback, useEffect } from "react"
import { useAddonStore } from "@/stores/addonStore"
import { sourceName, sourceOf } from "@/lib/songSource"
import { useServerStore } from "@/stores/serverStore"
import { useListWindow } from "@/lib/listWindow"
import { menuProps } from "@/components/menu/menuProps"
import { MoreButton } from "@/components/menu/MoreButton"
import { queueTarget, songsTarget } from "@/components/menu/targets"
import {
  DndContext,
  closestCenter,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core"
import {
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable"
import { CSS } from "@dnd-kit/utilities"

// ── Sortable queue item ────────────────────────────────────────────
function SortableQueueItem({
  song,
  actualIndex,
  queueLength,
  onSongClick,
  onMoveUp,
  onMoveDown,
  onRemove,
}: {
  song: Song
  actualIndex: number
  queueLength: number
  onSongClick: () => void
  onMoveUp: () => void
  onMoveDown: () => void
  onRemove: () => void
}) {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: `queue-${actualIndex}` })

  const target = () => queueTarget(song, actualIndex, false)

  const style: React.CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.5 : 1,
    background: isDragging ? "var(--fill-soft)" : undefined,
  }

  return (
    <div
      ref={setNodeRef}
      style={style}
      {...menuProps(target)}
      className="group has-more relative flex h-[52px] items-center gap-3 px-2 rounded-[12px] transition-colors cursor-pointer select-none hover:bg-[var(--fill-soft)]"
      onClick={onSongClick}
    >
      {/* Drag handle */}
      <span
        className="absolute -left-3.5 text-[var(--text-3)] opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity cursor-grab active:cursor-grabbing"
        aria-label="Drag to reorder"
        {...attributes}
        {...listeners}
      >
        <GripVertical className="h-3.5 w-3.5" />
      </span>

      <AlbumArt song={song} size="sm" className="flex-shrink-0 rounded-sm" />

      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-1.5 min-w-0">
          <p className="text-[13px] text-[var(--text)] truncate leading-tight">
            {song.title}
          </p>
          {sourceOf(song.source).kind !== "file" && (
            <span
              className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[13px] font-medium flex-shrink-0"
              style={{
                background: "var(--fill-soft)",
                color: "var(--text-2)",
                border: "1px solid var(--hair)",
              }}
            >
              <Cloud className="h-2.5 w-2.5" />
              {sourceName(song.source, useAddonStore.getState().addons, useServerStore.getState().servers)}
            </span>
          )}
        </div>
        <p className="text-[13px] text-[var(--text-2)] truncate">
          {displayArtist(song)}
        </p>
      </div>

      <span className="text-[13px] text-[var(--text-3)] tabular-nums flex-shrink-0 w-10 text-right group-hover:invisible group-focus-within:invisible group-data-menu-open:invisible">
        {formatDuration(song.duration)}
      </span>

      {/* what can be done with a row takes the place of its length */}
      <div className="absolute right-1 flex items-center opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 group-data-menu-open:opacity-100">
      <div className="flex flex-col flex-shrink-0">
        <button
          onClick={(e) => { e.stopPropagation(); onMoveUp() }}
          disabled={actualIndex === 0}
          className="h-4 w-5 flex items-center justify-center text-[var(--text-3)] hover:text-[var(--text)] disabled:opacity-40"
          aria-label="Move up"
        >
          <ChevronUp className="h-3 w-3" />
        </button>
        <button
          onClick={(e) => { e.stopPropagation(); onMoveDown() }}
          disabled={actualIndex === queueLength - 1}
          className="h-4 w-5 flex items-center justify-center text-[var(--text-3)] hover:text-[var(--text)] disabled:opacity-40"
          aria-label="Move down"
        >
          <ChevronDown className="h-3 w-3" />
        </button>
      </div>

      {/* Remove */}
      <button
        onClick={(e) => { e.stopPropagation(); onRemove() }}
        className="flex-shrink-0 h-6 w-6 rounded flex items-center justify-center text-[var(--text-3)] hover:text-[var(--danger)] hover:bg-[var(--danger)]/10 transition-colors"
        aria-label={`Remove ${song.title} from queue`}
      >
        <X className="h-3.5 w-3.5" />
      </button>
      <MoreButton target={target} label={`More for ${song.title}`} className="!h-6 !w-6" />
      </div>
    </div>
  )
}

/** A queue can hold the whole library: only the rows near the view are drawn. */
function UpNextRows({ songs, keep, row }: { songs: Song[]; keep: number; row: (song: Song, i: number) => React.ReactNode }) {
  // the rows in sight first, the ones just past them a frame later: all at once is one long frame
  const [overscan, setOverscan] = useState(0)
  useEffect(() => {
    const frame = requestAnimationFrame(() => setOverscan(6))
    return () => cancelAnimationFrame(frame)
  }, [])
  const { start, before, after, items } = useListWindow({ count: songs.length, estimateSize: () => QUEUE_ROW, getItemKey: (i) => i, overscan, keep })
  return (
    <div ref={start}>
      {/* a box, not a margin: a margin moves the start of the list itself, and the list then measures itself for ever */}
      <div style={{ height: before }} aria-hidden="true" />
      {items.map((item, n) => (
        // a dragged row is drawn far from the others
        <div key={item.key} style={{ height: QUEUE_ROW, marginTop: n === 0 ? 0 : item.start - items[n - 1].end }}>
          {row(songs[item.index], item.index)}
        </div>
      ))}
      <div style={{ height: after }} aria-hidden="true" />
    </div>
  )
}

const QUEUE_ROW = 54

// ── Sleep timer control ────────────────────────────────────────────
const SLEEP_MINUTES = [15, 30, 45, 60]
// Remembered across panel open/close so the chosen chip stays highlighted
let lastArmedMinutes: number | null = null

function SleepChip({ label, active, onClick }: { label: string; active: boolean; onClick: () => void }) {
  return (
    <button onClick={onClick} aria-pressed={active} className="chip">
      {label}
    </button>
  )
}

function SleepTimerControl() {
  const timer = usePlayerStore((state) => state.sleepTimer)
  const setSleepTimer = usePlayerStore((state) => state.setSleepTimer)
  const clearSleepTimer = usePlayerStore((state) => state.clearSleepTimer)
  // Active minutes chip = the one whose duration matches the armed timer
  const [, rerender] = useState(0)
  const activeMinutes = timer?.mode === "minutes" ? lastArmedMinutes : null
  return (
    <div
      className="px-5 py-3 flex-shrink-0"
      style={{ borderTop: "1px solid var(--hair)" }}
    >
      <div className="flex items-center gap-1.5 mb-2">
        <Moon className="h-3 w-3 text-[var(--text-3)]" strokeWidth={1.5} />
        <span className="text-[13px] font-medium">Sleep timer</span>
      </div>
      <div className="flex flex-wrap gap-1.5">
        <SleepChip label="Off" active={timer === null} onClick={clearSleepTimer} />
        {SLEEP_MINUTES.map((m) => (
          <SleepChip
            key={m}
            label={`${m} min`}
            active={activeMinutes === m}
            onClick={() => {
              lastArmedMinutes = m
              rerender((n) => n + 1)
              setSleepTimer({ mode: "minutes", endsAt: Date.now() + m * 60_000 })
            }}
          />
        ))}
        <SleepChip
          label="End of track"
          active={timer?.mode === "end-of-track"}
          onClick={() => setSleepTimer({ mode: "end-of-track" })}
        />
      </div>
    </div>
  )
}

// ── Main panel ─────────────────────────────────────────────────────
interface QueuePanelProps {
  open: boolean
  onClose: () => void
}

export function QueuePanel({ open, onClose }: QueuePanelProps) {
  const currentSong = usePlayerStore((state) => state.currentSong)
  const queue = usePlayerStore((state) => state.queue)
  const queueIndex = usePlayerStore((state) => state.queueIndex)
  const queueHistory = usePlayerStore((state) => state.queueHistory)
  const isPlaying = usePlayerStore((state) => state.isPlaying)
  const removeFromQueue = usePlayerStore((state) => state.removeFromQueue)
  const reorderQueue = usePlayerStore((state) => state.reorderQueue)
  const clearQueue = usePlayerStore((state) => state.clearQueue)
  const playSong = usePlayerStore((state) => state.playSong)
  const jumpTo = usePlayerStore((state) => state.jumpTo)

  const [historyOpen, setHistoryOpen] = useState(false)
  const [dragged, setDragged] = useState<string | null>(null)

  // Up Next = songs after current
  const upNext = queue.slice(queueIndex + 1)
  // History = last 20 entries (most recent last)
  const recentHistory = queueHistory.slice(-20).reverse()

  // dnd-kit sensors
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  )

  // Sortable IDs for up-next items
  const sortableIds = upNext.map((_, i) => `queue-${queueIndex + 1 + i}`)

  const handleDragEnd = useCallback(
    (event: DragEndEvent) => {
      const { active, over } = event
      if (!over || active.id === over.id) return

      const fromActual = Number(String(active.id).replace("queue-", ""))
      const toActual = Number(String(over.id).replace("queue-", ""))
      if (isNaN(fromActual) || isNaN(toActual) || fromActual === toActual) return

      reorderQueue(fromActual, toActual)
    },
    [reorderQueue]
  )

  return (
    <SidePanel
      open={open}
      onClose={onClose}
      label="Queue"
      closeLabel="Close queue panel"
      head={
        <>
          <ListMusic className="h-4 w-4 text-[var(--text-2)]" strokeWidth={1.5} />
          <h2 className="sec-title text-[var(--text)]">Queue</h2>
          {queue.length > 0 && (
            <span className="text-[13px] text-[var(--text-3)] tabular-nums">
              {queue.length} {queue.length === 1 ? "song" : "songs"}
            </span>
          )}
        </>
      }
    >
            {/* Scrollable content */}
            <div data-scroll-box="" className="flex-1 overflow-y-auto">
              <div>
              {queue.length === 0 && queueHistory.length === 0 ? (
                <Nothing place={{ kind: "queue" }} className="!px-5" />
              ) : (
                <>
                  {/* Now Playing */}
                  {currentSong && (
                    <div className="px-5 pt-5 pb-3">
                      <p className="text-[13px] text-[var(--text-3)] mb-3 font-medium">
                        Now Playing
                      </p>
                      <div
                        {...menuProps(() => queueTarget(currentSong, queueIndex, true))}
                        tabIndex={0}
                        className="has-more flex items-center gap-3 p-2 rounded-[12px]"
                      >
                        <AlbumArt song={currentSong} size="sm" className="shadow-[inset_0_0_0_1px_var(--hair)] flex-shrink-0" />
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <p className="text-[14px] font-medium text-[var(--night-lit)] truncate">
                              {currentSong.title}
                            </p>
                            {sourceOf(currentSong.source).kind !== "file" && (
                              <span
                                className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[13px] font-medium flex-shrink-0"
                                style={{
                                  background: "var(--fill-soft)",
                                  color: "var(--text-2)",
                                  border: "1px solid var(--hair)",
                                }}
                              >
                                <Cloud className="h-2.5 w-2.5" />
                                {sourceName(currentSong.source, useAddonStore.getState().addons, useServerStore.getState().servers)}
                              </span>
                            )}
                          </div>
                          <p className="text-[13px] text-[var(--text-2)] truncate">
                            {displayArtist(currentSong)}
                          </p>
                        </div>
                        <div className="flex-shrink-0">
                          <Equalizer playing={isPlaying} />
                        </div>
                        <span className="text-[13px] text-[var(--text-3)] tabular-nums flex-shrink-0 w-10 text-right">
                          {formatDuration(currentSong.duration)}
                        </span>
                        <MoreButton
                          target={() => queueTarget(currentSong, queueIndex, true)}
                          label={`More for ${currentSong.title}`}
                        />
                      </div>
                    </div>
                  )}

                  {/* Up Next */}
                  {upNext.length > 0 && (
                    <div className="px-5 pt-4 pb-3">
                      <p className="text-[13px] text-[var(--text-3)] mb-3 font-medium">
                        Up Next · {upNext.length}
                      </p>
                      <DndContext
                        sensors={sensors}
                        collisionDetection={closestCenter}
                        onDragStart={(e) => setDragged(String(e.active.id))}
                        onDragCancel={() => setDragged(null)}
                        onDragEnd={(e) => {
                          setDragged(null)
                          handleDragEnd(e)
                        }}
                      >
                        <SortableContext items={sortableIds} strategy={verticalListSortingStrategy}>
                          <UpNextRows
                            songs={upNext}
                            keep={dragged === null ? -1 : sortableIds.indexOf(dragged)}
                            row={(song, i) => {
                              const actualIndex = queueIndex + 1 + i
                              return (
                                <SortableQueueItem
                                  key={`${song.id}-${actualIndex}`}
                                  song={song}
                                  actualIndex={actualIndex}
                                  queueLength={queue.length}
                                  onSongClick={() => jumpTo(actualIndex)}
                                  onMoveUp={() => {
                                    if (actualIndex > 0) reorderQueue(actualIndex, actualIndex - 1)
                                  }}
                                  onMoveDown={() => {
                                    if (actualIndex < queue.length - 1) reorderQueue(actualIndex, actualIndex + 1)
                                  }}
                                  onRemove={() => removeFromQueue(actualIndex)}
                                />
                              )
                            }}
                          />
                        </SortableContext>
                      </DndContext>
                    </div>
                  )}

                  {/* History */}
                  {recentHistory.length > 0 && (
                    <div className="px-5 pt-4 pb-5">
                      <button
                        onClick={() => setHistoryOpen(!historyOpen)}
                        className="flex items-center gap-1.5 text-[13px] text-[var(--text-3)] hover:text-[var(--text-2)] transition-colors font-medium mb-3"
                      >
                        <span>History · {recentHistory.length}</span>
                        <motion.span
                          animate={{ rotate: historyOpen ? 180 : 0 }}
                          transition={{ duration: 0.2 }}
                        >
                          <ChevronDown className="h-3 w-3" />
                        </motion.span>
                      </button>
                      <AnimatePresence>
                        {historyOpen && (
                          <motion.div
                            className="flex flex-col gap-0.5"
                            initial={{ height: 0, opacity: 0 }}
                            animate={{ height: "auto", opacity: 1 }}
                            exit={{ height: 0, opacity: 0 }}
                            transition={{ duration: 0.2 }}
                          >
                            {recentHistory.map((song, i) => (
                              <div
                                key={`history-${song.id}-${i}`}
                                className="has-more flex items-center gap-2 px-2 py-1.5 rounded-md hover:bg-[var(--fill-soft)] transition-colors cursor-pointer active:bg-white/[0.03]"
                                onClick={() => playSong(song, queue)}
                                {...menuProps(() => songsTarget([song], { play: () => playSong(song, queue) }))}
                              >
                                <span className="text-[13px] text-[var(--text-3)] tabular-nums w-5 text-right flex-shrink-0">
                                  {recentHistory.length - i}
                                </span>

                                <AlbumArt song={song} size="sm" className="flex-shrink-0 rounded-sm" />

                                <div className="flex-1 min-w-0">
                                  <div className="flex items-center gap-1.5 min-w-0">
                                    <p className="text-[13px] text-[var(--text)] truncate leading-tight">
                                      {song.title}
                                    </p>
                                    {sourceOf(song.source).kind !== "file" && (
                                      <span
                                        className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[13px] font-medium flex-shrink-0"
                                        style={{
                                          background: "var(--fill-soft)",
                                          color: "var(--text-2)",
                                          border: "1px solid var(--hair)",
                                        }}
                                      >
                                        <Cloud className="h-2.5 w-2.5" />
                                        {sourceName(song.source, useAddonStore.getState().addons, useServerStore.getState().servers)}
                                      </span>
                                    )}
                                  </div>
                                  <p className="text-[13px] text-[var(--text-2)] truncate">
                                    {displayArtist(song)}
                                  </p>
                                </div>

                                <span className="text-[13px] text-[var(--text-3)] tabular-nums flex-shrink-0 w-10 text-right">
                                  {formatDuration(song.duration)}
                                </span>
                                <MoreButton
                                  target={() => songsTarget([song], { play: () => playSong(song, queue) })}
                                  label={`More for ${song.title}`}
                                />
                              </div>
                            ))}
                          </motion.div>
                        )}
                      </AnimatePresence>
                    </div>
                  )}

                  {/* Past songs (remaining history, not shown in collapsed view but hinted) */}
                  {queueHistory.length > 20 && (
                    <div className="px-5 pb-5">
                      <p className="text-[13px] text-[var(--text-3)] ">
                        +{queueHistory.length - 20} older songs in history
                      </p>
                    </div>
                  )}
                </>
              )}
              </div>
            </div>

            <SleepTimerControl />
            {/* Footer */}
            {queue.length > 1 && (
              <div
                className="px-5 py-3 flex-shrink-0"
                style={{ borderTop: "1px solid var(--hair)" }}
              >
                <button
                  onClick={clearQueue}
                  className="btn-quiet btn-sm w-full justify-center hover:!text-[var(--danger)]"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  Clear Queue
                </button>
              </div>
            )}
    </SidePanel>
  )
}
