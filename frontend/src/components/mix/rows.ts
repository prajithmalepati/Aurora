/* The part of a long menu that is drawn: only the rows in view, and a few around them. */
export const ROW = 38
const AROUND = 4

export function rowsInView(count: number, columns: number, scrollTop: number, height: number) {
  const rows = Math.ceil(count / columns)
  const top = Math.max(0, Math.min(Math.floor(scrollTop / ROW), rows - 1) - AROUND)
  const bottom = Math.min(rows, Math.ceil((scrollTop + height) / ROW) + AROUND)
  return { rows, first: top * columns, end: Math.min(count, bottom * columns) }
}

/** The scroll position that shows the item at `at`. */
export function scrollTo(at: number, columns: number, scrollTop: number, height: number): number {
  const top = Math.floor(at / columns) * ROW
  if (top < scrollTop) return top
  return top + ROW > scrollTop + height ? top + ROW - height : scrollTop
}
