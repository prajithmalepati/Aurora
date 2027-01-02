/* An empty place, standing where its first rows would be. */
import type { CSSProperties } from "react"
import { emptyPlace, type Place } from "@/lib/emptyPlace"

interface NothingProps {
  place: Place
  /** What the button does; without it there is none. */
  onAction?: () => void
  className?: string
  style?: CSSProperties
}

export function Nothing({ place, onAction, className = "", style }: NothingProps) {
  const { title, hint, action } = emptyPlace(place)
  return (
    <div className={`nothing ${className}`} style={style}>
      <h2>{title}</h2>
      {hint && <p>{hint}</p>}
      {action && onAction && (
        <button type="button" className="btn-sec" onClick={onAction}>
          {action}
        </button>
      )}
    </div>
  )
}
