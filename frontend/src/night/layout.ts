/* Where the covers of the wall stand: as large as they can be while the whole mix fits the window. */
import { phoneShape } from "@/lib/phone"

export interface Box {
  x: number
  y: number
  size: number
}

export function wallLayout(
  count: number,
  width: number,
  height: number,
  head: number,
): { boxes: Box[]; cols: number; height: number } {
  const gap = 10
  const phone = !!phoneShape()
  const pad = phone ? 16 : 32
  const w = width - pad * 2 + gap
  const h = height - head - 104
  let cols = Math.max(1, Math.floor(w / (phone ? 150 : 122)))
  while (cols > 3) {
    const c = w / (cols - 1)
    if (Math.ceil(count / (cols - 1)) * c > h || c > 300) break
    cols--
  }
  const cell = w / cols
  const boxes = Array.from({ length: count }, (_, i) => ({
    x: pad + (i % cols) * cell,
    y: head + 14 + Math.floor(i / cols) * cell,
    size: cell - gap,
  }))
  return { boxes, cols, height: head + 14 + Math.ceil(count / cols) * cell + 130 }
}

/** px for the two lines under an album's cover, with the space around them */
const NAMES = 58

/** The wall of Albums: larger covers, and under each its name. */
export function albumLayout(count: number, width: number, height: number, head: number): { boxes: Box[]; cols: number; height: number } {
  const phone = !!phoneShape()
  const gap = phone ? 14 : 22
  const pad = phone ? 16 : 32
  const w = width - pad * 2 + gap
  const h = height - head - 104
  let cols = Math.max(2, Math.floor(w / 206))
  while (cols > 3) {
    const c = w / (cols - 1)
    if (Math.ceil(count / (cols - 1)) * (c + NAMES - gap) > h || c > 300) break
    cols--
  }
  const cell = w / cols
  const row = cell - gap + NAMES
  const boxes = Array.from({ length: count }, (_, i) => ({
    x: pad + (i % cols) * cell,
    y: head + 14 + Math.floor(i / cols) * row,
    size: cell - gap,
  }))
  return { boxes, cols, height: head + 14 + Math.ceil(count / cols) * row + 130 }
}
