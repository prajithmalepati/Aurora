/* The menu's keyboard and place, without a page. */

export const isMenuKey = (e: { key: string; shiftKey: boolean }) =>
  e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey)

/** Where a key moves to among `labels` from `at` (-1: nowhere yet), or null if it is no move. */
export function step(key: string, at: number, labels: string[]): number | null {
  const n = labels.length
  if (!n) return null
  if (key === "ArrowDown") return (at + 1) % n
  if (key === "ArrowUp") return at <= 0 ? n - 1 : at - 1
  if (key === "Home") return 0
  if (key === "End") return n - 1
  if (key.length !== 1 || key === " ") return null
  const letter = key.toLowerCase()
  for (let i = 1; i <= n; i++) {
    const next = (at + i) % n
    if (labels[next].trim().toLowerCase().startsWith(letter)) return next
  }
  return null
}

interface Size {
  width: number
  height: number
}

const EDGE = 8

/** Keeps a menu of `size`, opened at (x, y), inside the window; it grows from the point it was opened at. */
export function place(x: number, y: number, size: Size, view: Size, flipTo = x) {
  const clamp = (v: number, max: number) => Math.max(0, Math.min(v, max))
  let left = x
  if (left + size.width > view.width - EDGE) left = flipTo - size.width
  left = Math.max(EDGE, Math.min(left, view.width - size.width - EDGE))
  let top = y
  if (top + size.height > view.height - EDGE) top = y - size.height
  if (top < EDGE) top = Math.max(EDGE, view.height - size.height - EDGE)
  return { left, top, originX: clamp(x - left, size.width), originY: clamp(y - top, size.height) }
}
