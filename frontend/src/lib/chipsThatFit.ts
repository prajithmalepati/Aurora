/** How many of `widths`, from the first, fit into `room` whole, leaving `more` for the count of the rest. */
export function chipsThatFit(widths: number[], room: number, gap: number, more: number): number {
  const taken = (n: number) => widths.slice(0, n).reduce((sum, width) => sum + width + gap, 0)
  if (taken(widths.length) - gap <= room) return widths.length
  let n = widths.length - 1
  while (n > 0 && taken(n) + more > room) n--
  return n
}
