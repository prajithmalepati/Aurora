/* A panel at the side that ends above the player bar. Nothing is dimmed: the view beside it and the bar stay
   usable, and from 1100 px on the view makes room for it. Escape closes it. */
import { useEffect, useRef, type ReactNode } from "react"
import { createPortal } from "react-dom"
import { AnimatePresence, motion, useReducedMotion } from "motion/react-sync"
import { X } from "lucide-react"

interface SidePanelProps {
  open: boolean
  onClose: () => void
  label: string
  closeLabel: string
  /** What stands left of the close button. */
  head: ReactNode
  children: ReactNode
}

export function SidePanel({ open, onClose, label, closeLabel, head, children }: SidePanelProps) {
  const reduced = useReducedMotion()
  const closeRef = useRef<HTMLButtonElement | null>(null)
  const onCloseRef = useRef(onClose)
  useEffect(() => {
    onCloseRef.current = onClose
  }, [onClose])

  // while it is out, a wide window gives it room beside the view (see .night-main)
  useEffect(() => {
    if (!open) return
    document.documentElement.toggleAttribute("data-panel-open", true)
    return () => {
      document.documentElement.toggleAttribute("data-panel-open", false)
    }
  }, [open])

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

  return createPortal(
    <AnimatePresence>
      {open && (
        <motion.aside
          data-side-panel=""
          aria-label={label}
          className="fixed right-0 top-0 z-40 flex w-full flex-col border-l border-[var(--hair)] bg-[var(--panel)] md:w-[380px]"
          style={{ bottom: "var(--night-dock, 102px)" }}
          initial={{ x: "100%" }}
          animate={{ x: 0 }}
          exit={{ x: "100%" }}
          transition={reduced ? { duration: 0 } : { duration: 0.22, ease: [0.23, 1, 0.32, 1] }}
        >
          <div className="flex flex-shrink-0 items-center justify-between gap-3 border-b border-[var(--hair)] py-3 pl-5 pr-3">
            <div className="flex min-w-0 items-center gap-2">{head}</div>
            <button ref={closeRef} onClick={onClose} className="btn-quiet btn-icon flex-none" aria-label={closeLabel}>
              <X className="h-4 w-4" />
            </button>
          </div>
          {children}
        </motion.aside>
      )}
    </AnimatePresence>,
    document.body,
  )
}
