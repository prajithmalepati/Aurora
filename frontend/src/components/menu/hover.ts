/* What the pointer means in a menu with lists beside it. */

/** ms it rests on an entry before the list beside that opens: passing over it opens none */
export const OPENS = 90
/** ms it has to get from an entry into the open list, over the entries between them */
export const CROSSES = 300

interface Point {
  x: number
  y: number
}

/** Whether `at` lies between `from`, where the pointer left the entry, and the near side of its list. */
export function onTheWay(from: Point, at: Point, list: { left: number; right: number; top: number; bottom: number }): boolean {
  const near = list.left > from.x - 20 ? list.left : list.right
  // a hand does not start quite where it points
  const start = from.x + (near > from.x ? -6 : 6)
  const part = (at.x - start) / (near - start)
  if (!(part >= 0 && part <= 1)) return false
  const between = (corner: number) => from.y + (corner - from.y) * part
  return at.y >= between(list.top) - 4 && at.y <= between(list.bottom) + 4
}
