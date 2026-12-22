/* The covers of a page's songs, standing above its list as in the song page, and what turns them: pointing at a row, the
   arrow keys, the song that plays. */
import { useCallback, useEffect, useRef, useState } from "react"
import { songsTarget } from "@/components/menu/targets"
import { displayArtist } from "@/lib/displayArtist"
import { stage } from "@/night/appStage"
import { shelfOf } from "@/night/covers"
import { usePlayerStore } from "@/stores/playerStore"
import type { Song } from "@/types"
import { openWith } from "./openWith"
import { ShelfRoom } from "./ShelfRoom"

export interface ShelfOf {
  songs: Song[]
  onPlay: (song: Song, index: number) => void
}

/** ms after pointing at a row in which a new song does not turn the covers away from it */
const HOLD = 4000

const indexOfPlaying = (songs: Song[]) => {
  const id = usePlayerStore.getState().currentSong?.id
  return id === undefined ? -1 : songs.findIndex((s) => s.id === id)
}

export function CoverShelf({ songs, onPlay, onFront }: ShelfOf & { onFront: (song: Song | null) => void }) {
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

  const song = songs[front]
  const look = (index: number) => {
    pointed.current = Date.now()
    turn(index)
  }
  const nameOf = (index: number) => (songs[index] ? `${songs[index].title}, ${displayArtist(songs[index])}` : "")
  return (
    <ShelfRoom
      label={song ? `Play ${song.title} by ${displayArtist(song)} and open the song page` : "Covers"}
      front={front}
      last={songs.length - 1}
      nameOf={nameOf}
      menu={(index) => (songs[index] ? songsTarget([songs[index]], { play: () => onPlay(songs[index], index) }) : null)}
      onOpen={() => {
        if (!song) return
        if (usePlayerStore.getState().currentSong?.id !== song.id) onPlay(song, front)
        openWith(song.id)
      }}
      onCover={look}
      onStep={look}
      onPoint={look}
    />
  )
}
