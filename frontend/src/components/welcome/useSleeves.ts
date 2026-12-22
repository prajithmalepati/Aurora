/* The sleeves of the first start. They begin empty; the covers the import finds fill those ahead, and the carousel turns to
   one after the other. */
import { useEffect, useRef, useState } from "react"
import { api } from "@/lib/api"
import { stage } from "@/night/appStage"
import type { ApiResponse, Song } from "@/types"
import { BEFORE, news, sleeves, type Found } from "./sleeves"

/** ms between two covers; faster when many wait */
const PACE = 900
const FAST = 420
/** covers that stand ahead in sight */
const AHEAD = 5
/** the last covers get their turn when the import is done */
const LAST = 4
/** how often the newest songs are asked for */
const ASK = 900

/** `front` is the cover in the middle, `seen` how many have been there. */
export function useSleeves(running: boolean): { front: Found | null; seen: number; settled: boolean } {
  const [found, setFound] = useState<Found[]>([])
  const [seen, setSeen] = useState(0)
  const [asked, setAsked] = useState(false)
  const known = useRef(new Set<string>())
  const at = useRef(BEFORE - 1)

  useEffect(() => {
    stage.setShelf(sleeves(found), at.current)
  }, [found])
  useEffect(() => () => stage.setShelf(null), [])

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
        at.current = BEFORE + next - 1
        stage.turnShelf(at.current)
        setSeen(next)
      },
      left > AHEAD ? FAST : PACE,
    )
    return () => clearTimeout(timer)
  }, [left, seen, found.length, running])

  return { front: found[seen - 1] ?? null, seen, settled: asked && left < 1 }
}
