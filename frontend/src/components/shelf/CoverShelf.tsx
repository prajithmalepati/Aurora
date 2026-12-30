/* The covers that stand above a list, as in the song page: the queue while something is loaded, else the page's own
   songs, turned by pointing at a row. A press on one plays it. */
import { useCallback, useEffect, useRef, useState } from "react"
import { songsTarget } from "@/components/menu/targets"
import { displayArtist } from "@/lib/displayArtist"
import { stage } from "@/night/appStage"
import { shelfOf } from "@/night/covers"
import { usePlayerStore } from "@/stores/playerStore"
import type { Song } from "@/types"
import { ShelfRoom } from "./ShelfRoom"
import { stands } from "./stands"

export interface ShelfOf {
  songs: Song[]
  onPlay: (song: Song, index: number) => void
}

export function CoverShelf({ songs: page, onPlay }: ShelfOf) {
  const current = usePlayerStore((s) => s.currentSong)
  const queue = usePlayerStore((s) => s.queue)
  const index = usePlayerStore((s) => s.queueIndex)
  const stand = (looked: number | undefined) => ({ current, queue, index, page, ...stands({ current, queue, index }, page, looked) })
  const [now, setNow] = useState(() => stand(undefined))
  // decided while rendering: what is in front follows the player and the list, and the pointer and keys turn it
  if (now.current !== current || now.queue !== queue || now.index !== index || now.page !== page) setNow(stand(now.songs[now.at]?.id))
  const { songs, at: front, queued } = now

  const shown = useRef<Song[]>([])
  useEffect(() => {
    if (shown.current === songs) return stage.turnShelf(front)
    // new songs behind them: what comes to the front is turned to first where it is there already, so that the covers
    // turn to it and are not swapped
    const already = shown.current.findIndex((s) => s.id === songs[front]?.id)
    if (already >= 0) stage.turnShelf(already)
    shown.current = songs
    stage.setShelf(shelfOf(songs), front)
  }, [songs, front])
  useEffect(
    () => () => {
      shown.current = []
      stage.setShelf(null)
    },
    [],
  )

  const turn = useCallback((to: number) => {
    setNow((was) => ({ ...was, at: Math.max(0, Math.min(was.songs.length - 1, to)) }))
  }, [])

  const play = (i: number) => {
    const song = songs[i]
    if (!song) return
    if (song.id === current?.id) stage.lift(true)
    else if (queued) usePlayerStore.getState().jumpTo(i)
    else onPlay(song, i)
  }
  const nameOf = (i: number): [string, string] => (songs[i] ? [songs[i].title, displayArtist(songs[i])] : ["", ""])
  const song = songs[front]
  return (
    <ShelfRoom
      label={song && song.id !== current?.id ? `Play ${song.title} by ${displayArtist(song)}` : "Open the song page"}
      front={front}
      last={songs.length - 1}
      nameOf={nameOf}
      menu={(i) => (songs[i] ? songsTarget([songs[i]], { play: () => play(i) }) : null)}
      onCover={play}
      onStep={turn}
      onPoint={current ? undefined : turn}
    />
  )
}
