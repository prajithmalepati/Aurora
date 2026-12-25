/* A side panel lies over the page. The one thing that makes way for it is the head's buttons: they slide left by what the
   panel would cover, with the panel, where there is room for that. */
import { useLayoutEffect, useRef, type RefObject } from "react"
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
  delete head.dataset.line
}

/** Whether the head is a name without a cover and the buttons beside it. */
function inOneLine({ children: [name, buttons] }: HTMLElement) {
  return !!name?.matches(".head-name") && name.getBoundingClientRect().bottom > buttons.getBoundingClientRect().top
}

/** Give the head the panel's room, if its parts still stand beside each other then, in as many lines as before. */
function makeRoom(head: HTMLElement, rows: HTMLElement[]) {
  free(head)
  const end = panelEdge(document.documentElement.clientWidth) - GAP
  const room = head.getBoundingClientRect().right - end
  if (room <= parseFloat(getComputedStyle(head).paddingRight || "0")) return
  const height = head.offsetHeight
  const whole = (e: Element) => e.scrollWidth <= e.clientWidth + 1
  // what sticks out into the head's own padding is no overflow to a browser
  const fits = () =>
    head.offsetHeight === height && rows.every((row) => whole(row) && row.getBoundingClientRect().right <= end + 1)
  if (inOneLine(head)) head.dataset.line = ""
  const title = head.querySelector("h1")
  const titled = () => !title || whole(title)
  head.style.paddingRight = `${room}px`
  head.dataset.aside = ""
  const roomy = fits()
  if (roomy && titled()) return
  // Play and Shuffle as their signs, unless a long title is cut all the same
  head.dataset.tight = ""
  if (fits() && (titled() || !roomy)) return
  if (roomy) delete head.dataset.tight
  else free(head)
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
  if (!moves || head.dataset.aside === undefined) return free(head)
  const aside = head.style.paddingRight
  const tight = head.dataset.tight !== undefined
  const line = head.dataset.line !== undefined
  free(head)
  const back = seen()
  head.style.paddingRight = aside
  head.dataset.aside = ""
  if (tight) head.dataset.tight = ""
  if (line) head.dataset.line = ""
  const ways = rows.map((row, i) =>
    row.animate([{ transform: `translateX(${from[i] - beside[i]}px)` }, { transform: `translateX(${back[i] - beside[i]}px)` }], GOES),
  )
  ways[0].onfinish = () => {
    free(head)
    ways.forEach((way) => way.cancel())
  }
}

/** `parts` names the rows of a head that has more than the one at its end. */
export function useMakeWay(head: RefObject<HTMLElement | null>, changes: unknown[], parts?: string) {
  const lifted = useStage((s) => s.lifted)
  const out = usePanelStore((s) => s.open !== null) && !lifted
  const was = useRef(out)

  useLayoutEffect(() => {
    const element = head.current
    if (!element) return
    place(element, parts, out, was.current !== out)
    was.current = out
    if (!out || typeof ResizeObserver === "undefined") return
    let width = element.offsetWidth
    const observer = new ResizeObserver(() => {
      if (element.offsetWidth === width) return
      width = element.offsetWidth
      place(element, parts, true, false)
    })
    observer.observe(element)
    return () => observer.disconnect()
    // the head is laid out again when what it holds changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [out, ...changes])
}
