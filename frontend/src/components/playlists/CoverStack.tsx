/* The picture of a playlist in the side bar: the covers of its first songs, one before the other as on its page. */
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react"
import { Cover } from "@/night/Cover"
import type { CoverSong } from "@/night/covers"
import { onPlaysChanged, playsVersion } from "@/lib/playsChanged"
import { libraryVersion, onLibraryChange } from "@/mix/stale"
import { asksForPlays, coversOf } from "./firstCovers"
import "./coverStack.css"

/** many songs changed one after the other are one change */
const PAUSE = 600

interface CoverStackProps {
  kind: "playlists" | "smart-playlists"
  id: number
  /** what else decides which songs are in it: the rule of a smart playlist */
  rule?: string
  /** shown while there are no covers */
  children: ReactNode
}

export function CoverStack({ kind, id, rule, children }: CoverStackProps) {
  const box = useRef<HTMLSpanElement>(null)
  const [covers, setCovers] = useState<CoverSong[]>([])
  const library = useSyncExternalStore(onLibraryChange, libraryVersion, libraryVersion)
  const plays = useSyncExternalStore(onPlaysChanged, playsVersion, playsVersion)
  const version = asksForPlays(rule) ? `${library} ${plays}` : `${library}`
  const read = useRef(false)
  useEffect(() => {
    let over = false
    let pause = 0
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return
      observer.disconnect()
      const ask = () => {
        read.current = true
        coversOf(kind, id, rule, version).then(
          (found) => !over && setCovers(found),
          () => {},
        )
      }
      if (read.current) pause = window.setTimeout(ask, PAUSE)
      else ask()
    })
    observer.observe(box.current!)
    return () => {
      over = true
      window.clearTimeout(pause)
      observer.disconnect()
    }
  }, [kind, id, rule, version])
  return (
    <span ref={box} className="cover-stack" aria-hidden="true">
      {covers.length ? covers.map((song) => <span key={song.id}><Cover song={song} /></span>) : children}
    </span>
  )
}
