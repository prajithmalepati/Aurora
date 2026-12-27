/* An empty place, standing where its first rows would be. */
import type { CSSProperties } from "react"
import { emptyPlace, type Place } from "@/lib/emptyPlace"
import { openDiscover, useDiscoverSource } from "@/stores/discoverStore"

interface NothingProps {
  place: Place
  /** What the button does; without it there is none. */
  onAction?: () => void
  className?: string
  style?: CSSProperties
}

export function Nothing({ place, onAction, className = "", style }: NothingProps) {
  const { title, hint, action } = emptyPlace(place)
  const discover = useDiscoverSource() && place.kind === "library"
  return (
    <div className={`nothing ${className}`} style={style}>
      <h2>{title}</h2>
      <p>{hint}</p>
      {action && onAction && (
        <button type="button" className="btn-sec" onClick={onAction}>
          {action}
        </button>
      )}
      {discover && (
        <button type="button" className="btn-sec" onClick={openDiscover}>
          Play something from Discover
        </button>
      )}
    </div>
  )
}
