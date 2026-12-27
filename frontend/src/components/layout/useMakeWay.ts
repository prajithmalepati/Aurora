/* What of a head gives way where the room is short: `data-tight` says how much of it (see shelf.css).
   A side panel lies over the page. The one thing that makes way for it is the head's buttons: they slide left by what the
   panel would cover, with the panel, where there is room for that. */
import { useLayoutEffect, useRef, type RefObject } from "react"
import { phoneShape } from "@/lib/phone"
import { prefersStill } from "@/lib/prefersStill"
import { useStage } from "@/night/stage"
import { usePanelStore } from "@/stores/panelStore"

/** px left free between the last button and the panel */
const GAP = 12

/** Where the panel's left edge comes to stand (see .side-well and .side-panel). */
export const panelEdge = (width: number) => width - 16 - Math.min(384, Math.min(440, width) - 32)

/** How the panel moves. */
const COMES: KeyframeAnimationOptions = { duration: 300, easing: "cubic-bezier(0.23, 1, 0.32, 1)" }
const GOES: KeyframeAnimationOptions = { duration: 200, easing: "cubic-bezier(0.4, 0, 1, 1)", fill: "forwards" }

function free(head: HTMLElement) {
  head.style.paddingRight = ""
  delete head.dataset.aside
  delete head.dataset.tight
}

const whole = (e: Element) => e.scrollWidth <= e.clientWidth + 1

function tighten(head: HTMLElement, by: number) {
  if (by) head.dataset.tight = String(by)
  else delete head.dataset.tight
}

/** How many lines the title takes, or would. */
function linesOf(title: Element) {
  const sentence = title.querySelector<HTMLElement>(".mix-say")
  return sentence ? Math.round(sentence.offsetHeight / parseFloat(getComputedStyle(title).lineHeight)) : 1
}

/** Let as little as possible give way for the rows to end at `end`, in a height that `stands`. Whether that can be. */
function fit(head: HTMLElement, rows: HTMLElement[], end: number, stands: (height: number) => boolean) {
  // what sticks out into the head's own padding is no overflow to a browser
  const fits = () =>
    stands(head.offsetHeight) && rows.every((row) => whole(row) && row.getBoundingClientRect().right <= end + 1)
  const title = head.querySelector("h1")
  // where the line under the name says more than a count, its lengths go before a word of it is cut
  const line = head.querySelector(".count-more")?.closest("p")
  const most = head.matches(".shelf-head") ? 5 : 1
  for (const by of most === 1 ? [0, 1] : [0, 1, 2, 3]) {
    tighten(head, by)
    if (fits() && (!title || (whole(title) && linesOf(title) === 1)) && (!line || whole(line))) return true
  }
  // Mix's sentence has a second line for what does not fit into one; 1.5 is 2 with a whole search field
  for (const by of title && linesOf(title) > 1 ? [1.5, 2, 3] : []) {
    tighten(head, by)
    if (fits() && linesOf(title!) <= 2) return true
  }
  // a long title is cut, and nothing more goes for it
  for (const all of line ? [true, false] : [false]) {
    for (let by = most === 1 ? 0 : 3; by <= most; by++) {
      tighten(head, by)
      if (fits() && (!all || whole(line!))) return true
    }
  }
  return false
}

/** The head without a panel. */
function settle(head: HTMLElement, rows: HTMLElement[]) {
  free(head)
  // a phone's head has its lines from phone.css, and there a panel lies over all of it
  if (phoneShape()) return
  if (!head.matches(".shelf-head")) return
  const height = head.offsetHeight
  // a sentence that gets more room may need a line less
  fit(head, rows, head.getBoundingClientRect().right - parseFloat(getComputedStyle(head).paddingRight || "0"), (now) => now <= height)
}

/** Give the head the panel's room, if its parts still stand beside each other then, in as many lines as before. */
function makeRoom(head: HTMLElement, rows: HTMLElement[]) {
  settle(head, rows)
  if (phoneShape()) return
  const end = panelEdge(document.documentElement.clientWidth) - GAP
  const room = head.getBoundingClientRect().right - end
  if (room <= parseFloat(getComputedStyle(head).paddingRight || "0")) return
  const height = head.offsetHeight
  head.style.paddingRight = `${room}px`
  head.dataset.aside = ""
  if (!fit(head, rows, end, (now) => now === height)) settle(head, rows)
}

/** The rows are drawn from where they are seen now: `room` is set once, the way there is by transform. */
function place(head: HTMLElement, parts: string | undefined, out: boolean, move: boolean) {
  const rows = parts ? [...head.querySelectorAll<HTMLElement>(parts)] : [head.lastElementChild as HTMLElement]
  if (!rows.length) return
  const seen = () => rows.map((row) => row.getBoundingClientRect().right)
  const from = seen()
  rows.forEach((row) => row.getAnimations?.().forEach((a) => a.cancel()))
  const moves = move && !prefersStill() && typeof head.animate === "function"
  if (out) {
    // a try that wraps the head, and is taken back, would still leave the list scrolled by the wrap (scroll anchoring)
    const view = head.closest("[data-scroll-main], .mix-wall")
    const at = view?.scrollTop ?? 0
    makeRoom(head, rows)
    if (view && view.scrollTop !== at) view.scrollTop = at
    seen().forEach((to, i) => {
      if (moves && from[i] !== to) rows[i].animate([{ transform: `translateX(${from[i] - to}px)` }, { transform: "none" }], COMES)
    })
    return
  }
  // on the way back the title gets its room when the buttons have left it
  const beside = seen()
  if (!moves || head.dataset.aside === undefined) return settle(head, rows)
  const aside = head.style.paddingRight
  const tight = Number(head.dataset.tight ?? 0)
  settle(head, rows)
  const back = seen()
  head.style.paddingRight = aside
  head.dataset.aside = ""
  tighten(head, tight)
  const ways = rows.map((row, i) =>
    row.animate([{ transform: `translateX(${from[i] - beside[i]}px)` }, { transform: `translateX(${back[i] - beside[i]}px)` }], GOES),
  )
  ways[0].onfinish = () => {
    // a row still on its way would be measured where it is drawn, past the head's end: everything would give way
    ways.forEach((way) => way.cancel())
    settle(head, rows)
  }
}

/** `parts` names the rows of a head that has more than the one at its end. */
export function useMakeWay(head: RefObject<HTMLElement | null>, changes: unknown[], parts?: string) {
  const lifted = useStage((s) => s.lifted)
  const out = usePanelStore((s) => s.open !== null) && !lifted
  const was = useRef(out)

  useLayoutEffect(() => {
    const element = head.current
    if (!element || typeof ResizeObserver === "undefined") return
    place(element, parts, out, was.current !== out)
    was.current = out
    let width = element.offsetWidth
    const observer = new ResizeObserver(() => {
      if (element.offsetWidth === width) return
      width = element.offsetWidth
      place(element, parts, out, false)
    })
    observer.observe(element)
    // the list puts its tools into the head by itself
    const tools = element.querySelector("[data-head-tools]")
    const news = tools && new MutationObserver(() => place(element, parts, out, false))
    news?.observe(tools!, { childList: true, characterData: true, subtree: true })
    return () => {
      observer.disconnect()
      news?.disconnect()
    }
    // the head is laid out again when what it holds changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [out, ...changes])
}
