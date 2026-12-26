/* A panel at the side that ends above the player bar. It lies over the view, which does not move; only the buttons in
   the view's head make way (see useMakeWay). Nothing is dimmed: the view and the bar stay usable. Escape closes it.
   It moves by CSS, so that it can be turned round halfway. */
import { startTransition, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react"
import { createPortal } from "react-dom"
import { X } from "lucide-react"
import { echo } from "@/night/echo"
import { usePanelStore } from "@/stores/panelStore"

interface SidePanelProps {
  open: boolean
  onClose: () => void
  label: string
  closeLabel: string
  /** What stands left of the close button. */
  head: ReactNode
  children: ReactNode
}

/** What a panel holds is drawn a frame after the panel itself, so that neither waits for the other: the panel is on its
 *  way when the rows are made. */
function Body({ children }: { children: ReactNode }) {
  const [here, setHere] = useState(false)
  useEffect(() => {
    let after: ReturnType<typeof setTimeout>
    const frame = requestAnimationFrame(() => {
      after = setTimeout(() => startTransition(() => setHere(true)))
    })
    return () => {
      cancelAnimationFrame(frame)
      clearTimeout(after)
    }
  }, [])
  return here ? children : null
}

/** ms after which a closed panel is taken away, should its transition never say that it has ended */
const GONE_BY = 400

export function SidePanel({ open, onClose, label, closeLabel, head, children }: SidePanelProps) {
  const swapped = usePanelStore((s) => s.swapped)
  const panel = useRef<HTMLElement | null>(null)
  const closeRef = useRef<HTMLButtonElement | null>(null)
  const onCloseRef = useRef(onClose)
  useEffect(() => {
    onCloseRef.current = onClose
  }, [onClose])

  // it stays on the page while it goes; the other panel taking its place, it goes at once
  const [mounted, setMounted] = useState(open)
  const [faded, setFaded] = useState(false)
  if (open && !mounted) {
    setMounted(true)
    setFaded(swapped)
  }
  if (!open && mounted && swapped) setMounted(false)

  useLayoutEffect(() => {
    const element = panel.current
    if (!element) return
    if (!open) {
      element.removeAttribute("data-open")
      const late = setTimeout(() => setMounted(false), GONE_BY)
      return () => clearTimeout(late)
    }
    // the one that took the other's place is out from its first drawing, see below
    if (faded) return
    const out = () => element.setAttribute("data-open", "")
    // drawn once where it comes from, so that it has a way to go
    const frame = requestAnimationFrame(out)
    return () => cancelAnimationFrame(frame)
  }, [open, mounted, faded])

  // it is a frosted pane in front of the scene, whose colours go on in it. Its place is the one it has when it is out, also
  // while it is on its way
  const picture = useRef<HTMLCanvasElement | null>(null)
  useEffect(() => {
    const element = panel.current
    if (!mounted || !element || !picture.current) return
    return echo(picture.current, () => {
      const well = element.parentElement!.getBoundingClientRect()
      return { x: well.x + element.offsetLeft, y: well.y + element.offsetTop, w: element.offsetWidth, h: element.offsetHeight }
    }, { soft: 12, most: "rgb(116 114 122)", over: "rgb(19 21 29 / 0.62)" })
  }, [mounted])

  // focus moves into the panel, and back to where it was
  useEffect(() => {
    if (!open) return
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
    // it may still be below its place: a focus that scrolls would pull the whole well up to it
    const raf = requestAnimationFrame(() => closeRef.current?.focus({ preventScroll: true }))
    const onKey = (e: KeyboardEvent) => {
      // a dialog or menu over the panel takes Escape for itself
      if (e.key === "Escape" && !e.defaultPrevented && !document.querySelector('[role="dialog"], [role="menu"]')) {
        onCloseRef.current()
      }
    }
    document.addEventListener("keydown", onKey)
    return () => {
      cancelAnimationFrame(raf)
      document.removeEventListener("keydown", onKey)
      opener?.focus()
    }
  }, [open])

  return createPortal(
    <div className="side-well">
      {mounted && <aside
        ref={panel}
        data-side-panel=""
        aria-label={label}
        className="side-panel"
        data-swapped={faded || undefined}
        // in the markup, not set after: a measurement taken in between would give it a way to travel
        data-open={faded && open ? "" : undefined}
        inert={!open}
        onTransitionEnd={(e) => {
          if (!open && e.target === e.currentTarget) setMounted(false)
        }}
      >
        <canvas ref={picture} aria-hidden="true" />
        <div className="flex flex-shrink-0 items-center justify-between gap-3 pt-3 pb-1 pl-5 pr-3">
          <div className="flex min-w-0 items-center gap-2">{head}</div>
          <button ref={closeRef} onClick={onClose} className="btn-quiet btn-icon flex-none" aria-label={closeLabel}>
            <X className="h-4 w-4" />
          </button>
        </div>
        <Body>{children}</Body>
      </aside>}
    </div>,
    document.body,
  )
}
