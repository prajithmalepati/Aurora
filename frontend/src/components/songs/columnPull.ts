/** The width of a column whose left edge was moved `moved` px (to the right is positive), within its limits. */
export function pulledWidth(start: number, moved: number, min: number, max: number): number {
  return Math.min(Math.max(start - moved, min), Math.max(min, max))
}
