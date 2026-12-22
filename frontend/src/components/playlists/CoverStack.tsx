/* The picture of a playlist in the side bar: the covers of its first songs, one before the other as on its page. */
import { useEffect, useRef, useState, type ReactNode } from "react"
import { Cover } from "@/night/Cover"
import type { CoverSong } from "@/night/covers"
import { coversOf } from "./firstCovers"
import "./coverStack.css"

interface CoverStackProps {
  kind: "playlists" | "smart-playlists"
  id: number
  /** changes when the playlist does */
  state: string
  /** shown while there are no covers */
  children: ReactNode
}

export function CoverStack({ kind, id, state, children }: CoverStackProps) {
  const box = useRef<HTMLSpanElement>(null)
  const [covers, setCovers] = useState<CoverSong[]>([])
  useEffect(() => {
    let over = false
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return
      observer.disconnect()
      coversOf(kind, id, state).then(
        (found) => !over && setCovers(found),
        () => {},
      )
    })
    observer.observe(box.current!)
    return () => {
      over = true
      observer.disconnect()
    }
  }, [kind, id, state])
  return (
    <span ref={box} className="cover-stack" aria-hidden="true">
      {covers.length ? covers.map((song) => <span key={song.id}><Cover song={song} /></span>) : children}
    </span>
  )
}
