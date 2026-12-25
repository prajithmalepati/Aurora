/* Albums: a wall of their covers, lit by the sky as in Mix. The cover of the one that is opened goes to stand above its
   songs, and back to its place on the wall. */
import { useCallback, useEffect, useMemo, useState } from "react"
import { useMenu } from "@/components/menu/store"
import { albumTarget } from "@/components/menu/targets"
import { CoverWall } from "@/components/wall/CoverWall"
import type { WallOf } from "@/components/wall/useCoverWall"
import { api } from "@/lib/api"
import { useSlow } from "@/lib/useSlow"
import { coverId, toSceneCover } from "@/night/covers"
import { albumLayout } from "@/night/layout"
import { useStage } from "@/night/stage"
import { Nothing } from "@/components/ui/Nothing"
import { keptList, useKept } from "@/stores/keptStore"
import { useImportStore } from "@/stores/importStore"
import { isPlayable, usePlayerStore } from "@/stores/playerStore"
import { useSongStore } from "@/stores/songStore"
import type { AlbumInfo, ApiResponse } from "@/types"
import { AlbumPage } from "./AlbumPage"
import { albumSong } from "./albumSong"
import { askAlbum, fetchAlbum } from "./fetchAlbum"

/** How far the wall was scrolled: it is there again when coming back. */
let scrolled = 0
const memory = { read: () => scrolled, keep: (scroll: number) => void (scrolled = scroll) }

/** How many albums there were when last seen: as many gray covers stand where the real ones will. */
let counted = 60

const songsOf = (n: number) => `${n.toLocaleString()} ${n === 1 ? "song" : "songs"}`

async function playAlbum({ album_name: name, album_artist: artist }: AlbumInfo) {
  const playable = (await fetchAlbum(name, artist)).filter(isPlayable)
  if (playable.length) usePlayerStore.getState().playSong(playable[0], playable, null, undefined, { kind: "album", name, by: artist })
}

export function AlbumsView() {
  const [albums, setAlbums] = useState<AlbumInfo[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  /** the album whose page is shown, by its name and artist: places change when songs do */
  const [open, setOpen] = useState<{ name: string; by?: string | null } | null>(null)
  const flat = useStage((s) => s.flat)

  // read again after the menu has changed songs
  const revision = useMenu((s) => s.revision)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    api.get<ApiResponse<AlbumInfo[]>>("/albums").then(
      (res) => {
        setError(null)
        setAlbums(res.data)
        if (res.data.length) counted = res.data.length
      },
      (reason: Error) => setError(reason.message),
    )
  }, [revision, attempt])

  const waits = !albums && !error
  const slow = useSlow(waits, 400)

  const visit = useMenu((s) => s.visit)
  useEffect(() => {
    if (!visit || !("album" in visit)) return
    useMenu.setState({ visit: null })
    const asked = { name: visit.album, by: visit.by }
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the menu asked for this album
    setOpen(asked)
    // the menu knows a song's artist; the wall may name its album with another, as "Various Artists"
    if (asked.by != null)
      void askAlbum(asked.name, asked.by).then(
        ({ album_artist }) => setOpen((now) => (now === asked ? { name: asked.name, by: album_artist } : now)),
        () => {},
      )
  }, [visit])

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
  const { status, offer } = useKept()
  const label = useCallback(
    (at: number) => {
      const { album_name: name, album_artist: artist, song_count: count } = albums![at]
      const kept = !!keptList(status, offer, { album: name, artist })
      return {
        action: `Open ${name} by ${artist}, ${songsOf(count)}${kept ? ", kept on this computer" : ""}`,
        name,
        detail: kept ? `${artist} · Kept` : artist,
      }
    },
    [albums, status, offer],
  )
  const song = useCallback((at: number) => albumSong(albums![at]), [albums])
  const menu = useCallback((at: number) => albumTarget({ name: albums![at].album_name, artist: albums![at].album_artist }), [albums])
  const show = (at: number) => setOpen({ name: albums![at].album_name, by: albums![at].album_artist })

  const openAt = open === null ? -1
    : (albums?.findIndex((album) => album.album_name === open.name && (open.by == null || album.album_artist === open.by)) ?? -1)
  if (albums && openAt >= 0) return <AlbumPage albums={albums} at={openAt} onAlbum={show} onBack={() => setOpen(null)} />

  return (
    <div className="mix" data-flat={flat || undefined} data-waiting={waits || undefined}>
      <CoverWall
        named
        wall={wall}
        gray={slow ? counted : 0}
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
        menu={menu}
        onPress={show}
        onPlay={(at) => void playAlbum(albums![at]).catch(() => {})}
      />
      {(error || albums?.length === 0) && (
        <Nothing
          className="mix-nothing"
          style={{ top: 76 }}
          place={error ? { kind: "unreadable", what: "albums" } : { kind: "albums" }}
          onAction={() => (error ? setAttempt((n) => n + 1) : useImportStore.getState().openDialog(() => setAttempt((n) => n + 1)))}
        />
      )}
    </div>
  )
}
