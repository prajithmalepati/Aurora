/* Which covers of the wall the scene holds. A library can have thousands of albums, and each held cover costs a
   texture layer, so only those around the view are held, with a few that have to be there wherever they stand. */
import type { Box } from "./layout"
import { coverLimit } from "./covers"

export interface WindowInput {
  /** the covers of the wall, in the order they stand */
  ids: readonly string[]
  /** where each stands, in the coordinates of the scrolling wall */
  boxes: readonly Box[]
  scroll: number
  /** height of the view */
  height: number
  /** the covers that were in view before: held once more, so that they can fly out */
  seen: readonly string[]
  /** the queue's nearest covers, nearest first: Now Playing stands them up */
  near: readonly string[]
  limit?: number
}

export interface CoverWindow {
  /** nearest first; `seen` and `near` may name covers that are not on the wall */
  held: string[]
  /** those of them in view now */
  seen: string[]
}

/** While scrolling, the covers are chosen again only when the view has moved by half a screen. */
export const movedFar = (scroll: number, chosenAt: number, height: number) =>
  Math.abs(scroll - chosenAt) > height / 2

export function chooseWindow(input: WindowInput): CoverWindow {
  const { ids, boxes, scroll, height, limit = coverLimit() } = input
  const middle = scroll + height / 2
  const inView: [distance: number, at: number][] = []
  const around: [distance: number, at: number][] = []
  for (let at = 0; at < boxes.length; at++) {
    const box = boxes[at]
    const end = box.y + box.size
    // one screen above and one below
    if (end < scroll - height || box.y > scroll + 2 * height) continue
    const distance = Math.abs(box.y + box.size / 2 - middle)
    ;(end > scroll && box.y < scroll + height ? inView : around).push([distance, at])
  }
  const nearest = (list: [number, number][]) => list.sort((a, b) => a[0] - b[0] || a[1] - b[1]).map(([, at]) => ids[at])
  const seen = nearest(inView)
  const held = new Set<string>()
  for (const list of [seen, input.near, input.seen, nearest(around)]) {
    for (const id of list) {
      if (held.size >= limit) break
      held.add(id)
    }
  }
  return { held: [...held], seen: seen.slice(0, limit) }
}
