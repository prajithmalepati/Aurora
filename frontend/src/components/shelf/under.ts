export interface Heads {
  /** what the scroller keeps free above the room: the menu button's place in a narrow window */
  pad: number
  /** heights: the room, the head, a line of tools that stays, the column headings */
  tall: number
  head: number
  line: number
  headings: number
  /** where head and headings are now, in the window; null for a page without them */
  headTop: number | null
  headingsTop: number | null
  /** where the scroller begins */
  viewTop: number
}

/** How much of a scrolled page is covered, from its top: down to the head, or to the column headings once these stand
 *  under it. `whole` is the most it can be. */
export function under({ pad, tall, head, line, headings, headTop, headingsTop, viewTop }: Heads) {
  const down = tall + head + line
  const whole = pad + down + headings
  // a page that comes up is still a little lower, and its head as much as its headings
  const room = headTop === null ? viewTop + pad : headTop - tall
  return { to: headingsTop !== null && headingsTop - room < down + 1 ? whole : pad + down, whole }
}
