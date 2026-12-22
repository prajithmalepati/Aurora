/* Where the covers of the wall stand: as large as they can be while the whole mix fits the window. */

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
  const pad = 32
  const w = width - pad * 2 + gap
  const h = height - head - 104
  let cols = Math.max(1, Math.floor(w / 122))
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
