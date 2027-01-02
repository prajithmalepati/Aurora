/* The carousel of the first start. It goes slowly from painting to painting; the covers the import finds take the places
   ahead, and it turns to one after the other. */
import { useEffect, useRef, useState } from "react"
import { api } from "@/lib/api"
import { stage } from "@/night/appStage"
import type { ApiResponse, Song } from "@/types"
import { PAINTINGS } from "./paintings"
import { news, sleeves, START, type Found } from "./sleeves"
import { stroll, type Stroll } from "./stroll"

/** ms between two covers; faster when many wait */
const PACE = 900
const FAST = 420
/** covers that stand ahead in sight */
const AHEAD = 5
/** the last covers get their turn when the import is done */
const LAST = 4
/** how often the newest songs are asked for */
const ASK = 900

interface Sleeves {
  /** the cover in the middle */
  front: Found | null
  /** how many have been there */
  seen: number
  settled: boolean
  turnTo: Stroll["turnTo"]
}

export function useSleeves(running: boolean): Sleeves {
  const [found, setFound] = useState<Found[]>([])
  const [seen, setSeen] = useState(0)
  const [asked, setAsked] = useState(false)
  const known = useRef(new Set<string>())
  /** the place in front, and the last one that had a painting in front */
  const at = useRef(START)
  const painted = useRef(START)

  useEffect(() => {
    stage.setShelf(sleeves(found, painted.current), at.current)
  }, [found])
  useEffect(() => {
    stage.setArt(PAINTINGS)
    return () => {
      stage.setShelf(null)
      stage.setArt([])
    }
  }, [])

  const idle = !running && !found.length
  const walk = useRef<Stroll | null>(null)
  // eslint-disable-next-line aurora/no-new-effect -- the scene turns the covers, and a clock says when
  useEffect(() => {
    if (!idle) return
    walk.current = stroll(at.current, (to) => { at.current = painted.current = to })
    return () => {
      walk.current?.stop()
      walk.current = null
    }
  }, [idle])

  // ask while the import runs, and once more when it has ended
  const ran = useRef(false)
  useEffect(() => {
    if (!running && !ran.current) return
    ran.current = true
    let over = false
    const ask = async () => {
      try {
        const { data } = await api.get<ApiResponse<Song[]>>("/songs?limit=60&sort=created_at&order=desc")
        const fresh = over ? [] : news(data, known.current)
        if (fresh.length) setFound((f) => [...f, ...fresh])
      } catch {
        // the next round asks again
      }
      if (!running && !over) setAsked(true)
    }
    void ask()
    const timer = running ? setInterval(ask, ASK) : undefined
    return () => {
      over = true
      clearInterval(timer)
      setAsked(false)
    }
  }, [running])

  // turn to the next one. With the import done nobody has to wait for hundreds of covers
  const left = found.length - seen
  useEffect(() => {
    if (left < 1) return
    const timer = setTimeout(
      () => {
        const next = running || left <= LAST ? seen + 1 : found.length - LAST
        at.current = painted.current + next
        stage.turnShelf(at.current)
        setSeen(next)
      },
      left > AHEAD ? FAST : PACE,
    )
    return () => clearTimeout(timer)
  }, [left, seen, found.length, running])

  return { front: found[seen - 1] ?? null, seen, settled: asked && left < 1, turnTo: (x, y) => walk.current?.turnTo(x, y) }
}
