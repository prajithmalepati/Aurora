/* Albums: a wall of their covers, lit by the sky as in Mix. The cover of the one that is opened goes to stand above its
   songs, and back to its place on the wall. */
import { useCallback, useEffect, useMemo, useState } from "react"
import { CoverWall } from "@/components/wall/CoverWall"
import type { WallOf } from "@/components/wall/useCoverWall"
import { api } from "@/lib/api"
import { coverId, toSceneCover } from "@/night/covers"
import { albumLayout } from "@/night/layout"
import { useStage } from "@/night/stage"
import { isPlayable, usePlayerStore } from "@/stores/playerStore"
import { useSongStore } from "@/stores/songStore"
import type { AlbumInfo, ApiResponse } from "@/types"
import { AlbumPage } from "./AlbumPage"
import { albumSong } from "./albumSong"
import { fetchAlbum } from "./fetchAlbum"

/** How far the wall was scrolled: it is there again when coming back. */
let scrolled = 0
const memory = { read: () => scrolled, keep: (scroll: number) => void (scrolled = scroll) }

const songsOf = (n: number) => `${n.toLocaleString()} ${n === 1 ? "song" : "songs"}`

async function playAlbum(name: string) {
  const playable = (await fetchAlbum(name)).filter(isPlayable)
  if (playable.length) usePlayerStore.getState().playSong(playable[0], playable)
}

export function AlbumsView() {
  const [albums, setAlbums] = useState<AlbumInfo[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [open, setOpen] = useState<number | null>(null)
  const flat = useStage((s) => s.flat)

  useEffect(() => {
    api.get<ApiResponse<AlbumInfo[]>>("/albums").then(
      (res) => setAlbums(res.data),
      (reason: Error) => setError(reason.message),
    )
  }, [])

  // "Albums" in the side bar leads back to the wall
  useEffect(() => useSongStore.subscribe((s, was) => void (s.scrollToTop !== was.scrollToTop && setOpen(null))), [])

  const wall = useMemo<WallOf | null>(() => {
    if (!albums) return null
    const byId = new Map(albums.map((album) => [coverId(albumSong(album)), album]))
    return {
      ids: albums.map((album) => coverId(albumSong(album))),
      cover: (id) => {
        const album = byId.get(id)
        return album && toSceneCover(albumSong(album))
      },
      expected: albums.length,
    }
  }, [albums])
  const label = useCallback(
    (at: number) => {
      const { album_name: name, album_artist: artist, song_count: count } = albums![at]
      return { action: `Open ${name} by ${artist}, ${songsOf(count)}`, name, detail: artist }
    },
    [albums],
  )
  const song = useCallback((at: number) => albumSong(albums![at]), [albums])

  if (albums && open !== null) return <AlbumPage albums={albums} at={open} onAlbum={setOpen} onBack={() => setOpen(null)} />

  return (
    <div className="mix" data-flat={flat || undefined}>
      <CoverWall
        named
        wall={wall}
        layOut={albumLayout}
        memory={memory}
        header={
          <div className="wall-head">
            <h1>Albums</h1>
            {albums && albums.length > 0 && <p>{`${albums.length.toLocaleString()} ${albums.length === 1 ? "album" : "albums"}`}</p>}
          </div>
        }
        label={label}
        song={song}
        onPress={setOpen}
        onPlay={(at) => void playAlbum(albums![at].album_name).catch(() => {})}
      />
      {(error || albums?.length === 0) && (
        <div className="mix-nothing">
          <h2>{error ? "Your albums could not be read." : "No albums yet."}</h2>
          <p>{error ?? "Add some songs and their albums appear here."}</p>
        </div>
      )}
    </div>
  )
}
