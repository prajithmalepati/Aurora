/* A side panel lies over the page. The one thing that makes way for it is the head's row of buttons: it slides left by
   what the panel would cover, with the panel, where there is room for that. */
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
}

/** Give the head the panel's room, if its parts still stand beside each other then, in as many lines as before. */
function makeRoom(head: HTMLElement, controls: HTMLElement) {
  free(head)
  const room = head.getBoundingClientRect().right - panelEdge(document.documentElement.clientWidth) + GAP
  if (room <= parseFloat(getComputedStyle(head).paddingRight || "0")) return
  const height = head.offsetHeight
  const fits = () =>
    head.offsetHeight === height && head.scrollWidth <= head.clientWidth + 1 && controls.scrollWidth <= controls.clientWidth + 1
  head.style.paddingRight = `${room}px`
  head.dataset.aside = ""
  if (fits()) return
  // Play and Shuffle as their signs
  head.dataset.tight = ""
  if (!fits()) free(head)
}

/** The controls are drawn from where they are seen now: `room` is set once, the way there is by transform. */
function place(head: HTMLElement, out: boolean, move: boolean) {
  const controls = head.lastElementChild as HTMLElement
  const seen = () => controls.getBoundingClientRect().right
  const from = seen()
  controls.getAnimations?.().forEach((a) => a.cancel())
  const moves = move && !prefersStill() && typeof controls.animate === "function"
  if (out) {
    // a try that wraps the head, and is taken back, would still leave the list scrolled by the wrap (scroll anchoring)
    const view = head.closest("[data-scroll-main]")
    const at = view?.scrollTop ?? 0
    makeRoom(head, controls)
    if (view && view.scrollTop !== at) view.scrollTop = at
    const by = from - seen()
    if (moves && by) controls.animate([{ transform: `translateX(${by}px)` }, { transform: "none" }], COMES)
    return
  }
  // on the way back the title gets its room when the buttons have left it
  const beside = seen()
  if (!moves || head.dataset.aside === undefined) return free(head)
  const aside = head.style.paddingRight
  head.style.paddingRight = ""
  const back = seen() - beside
  head.style.paddingRight = aside
  const way = controls.animate([{ transform: `translateX(${from - beside}px)` }, { transform: `translateX(${back}px)` }], GOES)
  way.onfinish = () => {
    free(head)
    way.cancel()
  }
}

export function useMakeWay(head: RefObject<HTMLElement | null>, changes: unknown[]) {
  const lifted = useStage((s) => s.lifted)
  const out = usePanelStore((s) => s.open !== null) && !lifted
  const was = useRef(out)

  useLayoutEffect(() => {
    const element = head.current
    if (!element) return
    place(element, out, was.current !== out)
    was.current = out
    if (!out || typeof ResizeObserver === "undefined") return
    let width = element.offsetWidth
    const observer = new ResizeObserver(() => {
      if (element.offsetWidth === width) return
      width = element.offsetWidth
      place(element, true, false)
    })
    observer.observe(element)
    return () => observer.disconnect()
    // the head is laid out again when what it holds changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [out, ...changes])
}
