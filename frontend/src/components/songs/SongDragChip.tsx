import { FADE_MS, useSongDrag } from "./songDrag"

/** What is held, beside the pointer and never past the window's edge. Seen only: the keyboard has the menu. */
export function SongDragChip() {
  const { held, leaving, over } = useSongDrag()
  if (!held) return null
  return (
    <div
      data-song-drag
      aria-hidden="true"
      className="pointer-events-none fixed left-0 top-0 z-[80] max-w-[280px] truncate rounded-[10px] bg-[var(--panel)] px-3 py-1.5 text-[13px] text-[var(--text)] shadow-[0_0_0_1px_var(--hair-2)]"
      style={{
        transform: `translate(min(${held.x + 14}px, calc(100vw - 100% - 8px)), min(${held.y + 14}px, calc(100vh - 100% - 8px)))`,
        ...(leaving && { opacity: 0, transition: `opacity ${FADE_MS}ms ease-out` }),
      }}
    >
      {over ? `Add to ${over.name}` : held.text}
    </div>
  )
}
