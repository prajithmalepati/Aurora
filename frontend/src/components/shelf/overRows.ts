/* Rows pass under a page's head and column headings. There the scene lies over them, as a copy (night/echo.ts), so that
   they end cleanly under the headings and the sky or the covers go on unbroken. */
import { stage } from "@/night/appStage"
import { echo } from "@/night/echo"
import { useStage } from "@/night/stage"
import { under } from "./under"

/** ms the page takes to go when the song page opens */
const GOES = 320

interface Room {
  /** what the scroller keeps free at its top */
  pad: number
  /** where the head stays, below that; null where it is scrolled away with the page */
  tall: number | null
}

export function overRows(canvas: HTMLCanvasElement, scroller: HTMLElement, room: () => Room) {
  const root = document.documentElement
  // The copy has one size for all of that and is cut to what is needed: a canvas that changes its size costs frames
  let covered = 0
  let whole = 0
  let left = 0
  const roll = () => {
    // a list wider than the page takes what is above it along sideways: the copy stays where the page is
    if (scroller.scrollLeft || left) {
      const off = scroller.getBoundingClientRect().x - canvas.parentElement!.getBoundingClientRect().x
      if (off !== left) canvas.style.left = `${(left = off)}px`
    }
    let to = 0
    if (scroller.scrollTop > 0) {
      const { pad, tall } = room()
      const head = tall === null ? null : scroller.querySelector(".shelf-head")
      const headings = scroller.querySelector(".song-list .song-head")?.getBoundingClientRect()
      const line = tall === null ? null : scroller.querySelector<HTMLElement>(".song-tools")
      const now = under({
        pad,
        tall: tall ?? 0,
        head: head?.clientHeight ?? 0,
        line: line?.offsetHeight ?? 0,
        headings: headings?.height ?? 0,
        headTop: head?.getBoundingClientRect().top ?? null,
        headingsTop: headings?.top ?? null,
        viewTop: scroller.getBoundingClientRect().top,
      })
      to = now.to
      whole = now.whole
    }
    if (to === covered) return
    root.toggleAttribute("data-under", (covered = to) > 0)
    if (to) canvas.style.clipPath = `inset(0 0 ${whole - to}px)`
    stage.redraw()
  }
  let gone = 0
  let [wide, high] = [0, 0]
  const offLifted = useStage.subscribe((s, was) => {
    if (s.lifted !== was.lifted) gone = s.lifted ? performance.now() + GOES : 0
  })
  const offEcho = echo(canvas, () => {
    if (!covered || (gone && performance.now() > gone)) return null
    const view = scroller.getBoundingClientRect()
    const w = scroller.clientWidth
    if (w !== wide || whole !== high) {
      canvas.style.width = `${(wide = w)}px`
      canvas.style.height = `${(high = whole)}px`
    }
    return { x: view.x, y: view.top, w, h: whole }
  })
  root.setAttribute("data-over-rows", "")
  scroller.addEventListener("scroll", roll, { passive: true })
  return {
    roll,
    off: () => {
      offEcho()
      offLifted()
      scroller.removeEventListener("scroll", roll)
      for (const name of ["data-over-rows", "data-under"]) root.removeAttribute(name)
    },
  }
}
