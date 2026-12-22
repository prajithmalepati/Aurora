/* The covers of a page's songs, standing above its list as in the song page. The scene draws them; here is the room they
   take, where they can be pressed, and what turns them: pointing at a row, the arrow keys, the song that plays. */
import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react"
import { displayArtist } from "@/lib/displayArtist"
import { stage } from "@/night/appStage"
import { shelfOf } from "@/night/covers"
import type { SceneFrame } from "@/night/scene"
import { usePlayerStore } from "@/stores/playerStore"
import type { Song } from "@/types"

export interface ShelfOf {
  songs: Song[]
  onPlay: (song: Song, index: number) => void
}

/** ms a pointer rests on a row before the covers turn to it: passing over a list turns nothing */
const REST = 80
/** ms after pointing at a row in which a new song does not turn the covers away from it */
const HOLD = 4000
/** covers that can be pressed */
const PRESSABLE = 7

const indexOfPlaying = (songs: Song[]) => {
  const id = usePlayerStore.getState().currentSong?.id
  return id === undefined ? -1 : songs.findIndex((s) => s.id === id)
}

/** Open the song page as soon as this song is the current one. */
function openWith(id: number) {
  if (usePlayerStore.getState().currentSong?.id === id) return stage.lift(true)
  const stop = () => {
    off()
    clearTimeout(late)
  }
  const off = usePlayerStore.subscribe((s) => {
    if (s.currentSong?.id !== id) return
    stop()
    // the queue is in the scene once every listener of this change has run
    queueMicrotask(() => stage.lift(true))
  })
  const late = setTimeout(stop, 4000)
}

export function CoverShelf({ songs, onPlay, onFront }: ShelfOf & { onFront: (song: Song | null) => void }) {
  const room = useRef<HTMLDivElement>(null)
  const list = useRef(songs)
  const at = useRef(0)
  const pointed = useRef(0)
  const [front, setFront] = useState(0)

  const turn = useCallback((index: number) => {
    const to = Math.max(0, Math.min(list.current.length - 1, index))
    if (to === at.current) return
    at.current = to
    setFront(to)
    stage.turnShelf(to)
  }, [])

  useEffect(() => {
    // the same song stays in front when the list grows or is sorted again; else the one that plays, else the first
    const was = list.current[at.current]?.id
    const same = songs === list.current ? -1 : songs.findIndex((s) => s.id === was)
    list.current = songs
    const playing = indexOfPlaying(songs)
    at.current = same >= 0 && Date.now() - pointed.current < HOLD ? same : Math.max(0, playing)
    setFront(at.current)
    stage.setShelf(shelfOf(songs), at.current)
  }, [songs])
  useEffect(() => () => stage.setShelf(null), [])

  useEffect(() => onFront(songs[front] ?? null), [songs, front, onFront])

  // the song that plays comes to the front, unless someone is just looking through the list
  useEffect(
    () =>
      usePlayerStore.subscribe((s, was) => {
        if (s.currentSong?.id === was.currentSong?.id || Date.now() - pointed.current < HOLD) return
        const playing = indexOfPlaying(list.current)
        if (playing >= 0) turn(playing)
      }),
    [turn],
  )

  useEffect(() => {
    const element = room.current!
    const scroller = element.closest<HTMLElement>("[data-scroll-main]")!
    const measure = () => {
      const box = element.getBoundingClientRect()
      stage.setShelfPlace({ x: box.x + box.width / 2, foot: box.bottom + scroller.scrollTop - 18, size: box.height * 0.65 })
    }
    const roll = () => stage.setShelfScroll(scroller.scrollTop)
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    measure()
    roll()
    let rest: ReturnType<typeof setTimeout> | undefined
    const point = (event: Event) => {
      const row = (event.target as Element).closest?.("[data-at]")
      clearTimeout(rest)
      if (!row) return
      rest = setTimeout(() => {
        pointed.current = Date.now()
        if (scroller.scrollTop < element.offsetHeight) turn(Number(row.getAttribute("data-at")))
      }, REST)
    }
    const leave = () => clearTimeout(rest)
    scroller.addEventListener("scroll", roll, { passive: true })
    scroller.addEventListener("pointerover", point)
    scroller.addEventListener("focusin", point)
    scroller.addEventListener("pointerleave", leave)
    return () => {
      leave()
      observer.disconnect()
      scroller.removeEventListener("scroll", roll)
      scroller.removeEventListener("pointerover", point)
      scroller.removeEventListener("focusin", point)
      scroller.removeEventListener("pointerleave", leave)
      stage.setShelfScroll(0)
    }
  }, [turn])

  // the buttons go where the scene draws the covers. Styles only: this runs with every frame
  const buttons = useRef<(HTMLButtonElement | null)[]>([])
  useEffect(() => {
    let shown = ""
    return stage.onFrame(({ shelf }: SceneFrame) => {
      const element = room.current
      if (!element) return
      const spots = shelf.slice(-PRESSABLE).reverse()
      const now = spots.map((s) => `${s.index} ${s.x.toFixed()} ${s.y.toFixed()}`).join()
      if (now === shown) return
      shown = now
      const box = element.getBoundingClientRect()
      buttons.current.forEach((button, i) => {
        const spot = spots[i]
        if (!button) return
        button.hidden = !spot
        if (!spot) return
        const song = list.current[spot.index]
        button.dataset.song = String(spot.index)
        button.title = song ? `${song.title}, ${displayArtist(song)}` : ""
        button.style.zIndex = String(PRESSABLE - i)
        button.style.width = button.style.height = `${spot.size}px`
        button.style.transform = `translate(${spot.x - spot.size / 2 - box.x}px, ${spot.y - spot.size / 2 - box.y}px)`
      })
    })
  }, [])

  const song = songs[front]
  const open = () => {
    if (!song) return
    if (usePlayerStore.getState().currentSong?.id !== song.id) onPlay(song, front)
    openWith(song.id)
  }
  const keys = (event: KeyboardEvent) => {
    const to = { ArrowLeft: front - 1, ArrowUp: front - 1, ArrowRight: front + 1, ArrowDown: front + 1, Home: 0, End: songs.length - 1 }[event.key]
    if (to === undefined) return
    event.preventDefault()
    event.stopPropagation()
    pointed.current = Date.now()
    turn(to)
  }

  return (
    <div className="shelf-room" ref={room}>
      <button className="shelf-front" onClick={open} onKeyDown={keys} aria-label={song ? `Play ${song.title} by ${displayArtist(song)} and open the song page` : "Covers"} />
      {Array.from({ length: PRESSABLE }, (_, i) => (
        <button
          key={i}
          ref={(b) => void (buttons.current[i] = b)}
          className="shelf-cover"
          hidden
          tabIndex={-1}
          aria-hidden="true"
          onClick={(event) => {
            const to = Number(event.currentTarget.dataset.song)
            pointed.current = Date.now()
            if (to === at.current) open()
            else turn(to)
          }}
        />
      ))}
    </div>
  )
}
