/* An empty place, standing where its first rows would be. */
import type { CSSProperties } from "react"
import { emptyPlace, type Place } from "@/lib/emptyPlace"

interface NothingProps {
  place: Place
  /** What the button does; without it there is none. */
  onAction?: () => void
  /** A second way on. */
  other?: { label: string; onPress: () => void } | null
  className?: string
  style?: CSSProperties
}

export function Nothing({ place, onAction, other, className = "", style }: NothingProps) {
  const { title, hint, action } = emptyPlace(place)
  return (
    <div className={`nothing ${className}`} style={style}>
      <h2>{title}</h2>
      <p>{hint}</p>
      {action && onAction && (
        <button type="button" className="btn-sec" onClick={onAction}>
          {action}
        </button>
      )}
      {other && (
        <button type="button" className="btn-sec" onClick={other.onPress}>
          {other.label}
        </button>
      )}
    </div>
  )
}
