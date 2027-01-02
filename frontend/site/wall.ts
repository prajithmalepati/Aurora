/* Where the covers of the filtered wall stand: all of them in sight, as large as the room allows. */
import type { Song } from "./songs"

export interface Room {
  x: number
  y: number
  width: number
  height: number
}

export interface Place {
  x: number
  y: number
  size: number
}

const GAP = 10
const LARGEST = 230

export function fitWall(count: number, room: Room): Place[] {
  if (!count) return []
  let best = { size: 0, cols: 1 }
  for (let cols = 1; cols <= count; cols++) {
    const rows = Math.ceil(count / cols)
    const size = Math.min((room.width + GAP) / cols - GAP, (room.height + GAP) / rows - GAP, LARGEST)
    if (size > best.size) best = { size, cols }
  }
  const { size, cols } = best
  const cell = size + GAP
  const rows = Math.ceil(count / cols)
  const top = room.y + Math.max(0, (room.height + GAP - rows * cell) / 2)
  return Array.from({ length: count }, (_, i) => {
    const row = Math.floor(i / cols)
    // the last row stands in the middle too
    const inRow = row === rows - 1 ? count - row * cols : cols
    return { x: room.x + (room.width + GAP - inRow * cell) / 2 + (i % cols) * cell, y: top + row * cell, size }
  })
}

export interface Pick {
  kind: string
  /** "1800-1850", or nothing for any time */
  time: string
}

export function picked(songs: Song[], { kind, time }: Pick): Song[] {
  const [from, to] = time ? time.split("-").map(Number) : [0, 9999]
  return songs.filter((s) => (!kind || s.kind === kind) && s.year >= from && s.year <= to)
}
