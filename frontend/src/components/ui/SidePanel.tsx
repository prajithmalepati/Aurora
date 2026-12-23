/* A panel at the side that ends above the player bar. It lies over the view, which does not move; only the buttons in
   the view's head make way (see useMakeWay). Nothing is dimmed: the view and the bar stay usable. Escape closes it.
   It moves by CSS, so that it can be turned round halfway. */
import { useDeferredValue, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react"
import { createPortal } from "react-dom"
import { X } from "lucide-react"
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

/** What a panel holds is drawn after the panel itself, in slices, so that the frame it comes in is not held up. */
function Body({ children }: { children: ReactNode }) {
  return useDeferredValue(true, false) ? children : null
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
    const out = () => element.setAttribute("data-open", "")
    if (faded) return out()
    // drawn once where it comes from, so that it has a way to go
    const frame = requestAnimationFrame(out)
    return () => cancelAnimationFrame(frame)
  }, [open, mounted, faded])

  // focus moves into the panel, and back to where it was
  useEffect(() => {
    if (!open) return
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const raf = requestAnimationFrame(() => closeRef.current?.focus())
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

  if (!mounted) return null
  return createPortal(
    <div className="side-well">
      <aside
        ref={panel}
        data-side-panel=""
        aria-label={label}
        className="side-panel"
        data-swapped={faded || undefined}
        inert={!open}
        onTransitionEnd={(e) => {
          if (!open && e.target === e.currentTarget) setMounted(false)
        }}
      >
        <div className="flex flex-shrink-0 items-center justify-between gap-3 pt-3 pb-1 pl-5 pr-3">
          <div className="flex min-w-0 items-center gap-2">{head}</div>
          <button ref={closeRef} onClick={onClose} className="btn-quiet btn-icon flex-none" aria-label={closeLabel}>
            <X className="h-4 w-4" />
          </button>
        </div>
        <Body>{children}</Body>
      </aside>
    </div>,
    document.body,
  )
}
