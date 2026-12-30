/* Above the songs of an album stands its cover, and beside it the albums next to it on the wall. */
import { useEffect } from "react"
import { stage } from "@/night/appStage"
import { toSceneCover } from "@/night/covers"
import { albumSong } from "@/components/albums/albumSong"
import { albumTarget } from "@/components/menu/targets"
import type { AlbumInfo } from "@/types"
import { ShelfRoom } from "./ShelfRoom"

export interface AlbumsOf {
  albums: AlbumInfo[]
  /** the album of this page */
  at: number
  /** another album was chosen */
  onAlbum: (at: number) => void
  /** play this one and open the song page */
  onOpen: () => void
}

export function AlbumShelf({ albums, at, onAlbum, onOpen }: AlbumsOf) {
  useEffect(() => {
    // the numbers of songs are positive: an album is never taken for one
    stage.setShelf({ length: albums.length, id: (i) => -1 - i, cover: (i) => toSceneCover(albumSong(albums[i])) }, at)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the album on the page changes by turning, below
  }, [albums])
  useEffect(() => stage.turnShelf(at), [at])
  useEffect(() => () => stage.setShelf(null), [])

  const nameOf = (i: number): [string, string] => (albums[i] ? [albums[i].album_name, albums[i].album_artist] : ["", ""])
  return (
    <ShelfRoom
      label={`Play ${nameOf(at).join(", ")} and open the song page`}
      front={at}
      last={albums.length - 1}
      nameOf={nameOf}
      menu={(i) => (albums[i] ? albumTarget({ name: albums[i].album_name, artist: albums[i].album_artist, onAlbumPage: i === at }) : null)}
      onCover={(i) => (i === at ? onOpen() : onAlbum(i))}
      onStep={onAlbum}
    />
  )
}
