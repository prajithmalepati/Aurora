import { MoreHorizontal } from "lucide-react"
import { openMenu } from "@/stores/menuStore"
import type { Target } from "@/lib/menuTarget"

/** The three dots on a row or cover, which open its menu. Put `has-more` on what it belongs to. */
export function MoreButton({ target, label, className = "", style, tabIndex }: {
  target: () => Target
  label: string
  className?: string
  style?: React.CSSProperties
  tabIndex?: number
}) {
  return (
    <button
      type="button"
      className={`more ${className}`}
      style={style}
      aria-label={label}
      aria-haspopup="menu"
      tabIndex={tabIndex}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.stopPropagation()
        const mark = e.currentTarget.closest(".has-more")
        // a click from the keyboard has no count
        openMenu(e.currentTarget, target(), { keyboard: e.detail === 0, mark })
      }}
    >
      <MoreHorizontal size={16} strokeWidth={1.75} aria-hidden="true" />
    </button>
  )
}
