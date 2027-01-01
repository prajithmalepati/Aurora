/* Albums: a wall of their covers, lit by the sky as in Mix. The cover of the one that is opened goes to stand above its
   songs, and back to its place on the wall. */
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react"
import { ViewHeader } from "@/components/layout/ViewHeader"
import { useMenu } from "@/stores/menuStore"
import { albumTarget } from "@/components/menu/targets"
import { CoverWall } from "@/components/wall/CoverWall"
import type { WallOf } from "@/components/wall/useCoverWall"
import { SortTool } from "@/components/ui/SortTool"
import { api } from "@/lib/api"
import { playAlbums } from "@/mix/play"
import { useSlow } from "@/lib/useSlow"
import { coverId, toSceneCover } from "@/night/covers"
import { albumLayout } from "@/night/layout"
import { useStage } from "@/night/stage"
import { Nothing } from "@/components/ui/Nothing"
import { libraryVersion, onLibraryChange } from "@/mix/stale"
import { keptList, useKept } from "@/stores/keptStore"
import { useImportStore } from "@/stores/importStore"
import { useSongStore } from "@/stores/songStore"
import type { AlbumInfo, ApiResponse } from "@/types"
import { AlbumPage } from "./AlbumPage"
import { ALBUM_ORDERS, findAlbums, inOrder, type AlbumOrder } from "./albumOrder"
import { albumSong } from "./albumSong"
import { askAlbum } from "./fetchAlbum"
import { playAlbum } from "./playAlbum"
import { device } from "@/lib/android"

/** How the wall was left: it is so again when coming back. */
const left: { scroll: number; find: string; order: AlbumOrder } = { scroll: 0, find: "", order: "album" }
const memory = { read: () => left.scroll, keep: (scroll: number) => void (left.scroll = scroll) }

/** How many albums there were when last seen: as many gray covers stand where the real ones will. */
let counted = 60

const songsOf = (n: number) => `${n.toLocaleString()} ${n === 1 ? "song" : "songs"}`

export function AlbumsView() {
  const [all, setAll] = useState<AlbumInfo[] | null>(null)
  const [find, setFind] = useState(left.find)
  const [order, setOrder] = useState(left.order)
  useEffect(() => void Object.assign(left, { find, order }), [find, order])
  const ordered = useMemo(() => all && inOrder(all, order), [all, order])
  /** what the wall shows */
  const albums = useMemo(() => ordered && findAlbums(ordered, find), [ordered, find])
  const [error, setError] = useState<string | null>(null)
  /** the album whose page is shown, by its name and artist: places change when songs do */
  const [open, setOpen] = useState<{ name: string; by?: string | null } | null>(null)
  const flat = useStage((s) => s.flat)
  const [headHeight, setHeadHeight] = useState(0)

  // read again after the menu has changed songs, or a cover was found
  const revision = useMenu((s) => s.revision)
  const library = useSyncExternalStore(onLibraryChange, libraryVersion)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    api.get<ApiResponse<AlbumInfo[]>>("/albums").then(
      (res) => {
        setError(null)
        setAll(res.data)
        if (res.data.length) counted = res.data.length
      },
      (reason: Error) => setError(reason.message),
    )
  }, [revision, library, attempt])

  const waits = !all && !error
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
    if (!albums || !all) return null
    const byId = new Map(all.map((album) => [coverId(albumSong(album)), album]))
    return {
      ids: albums.map((album) => coverId(albumSong(album))),
      cover: (id) => {
        const album = byId.get(id)
        return album && toSceneCover(albumSong(album))
      },
      expected: all.length,
      by: `${order} ${find}`,
    }
  }, [all, albums, order, find])
  const { status, offer } = useKept()
  const label = useCallback(
    (at: number) => {
      const { album_name: name, album_artist: artist, song_count: count } = albums![at]
      const kept = !!keptList(status, offer, { album: name, artist })
      return {
        action: `Open ${name} by ${artist}, ${songsOf(count)}${kept ? `, kept on this ${device}` : ""}`,
        name,
        detail: kept ? `${artist} · Kept` : artist,
      }
    },
    [albums, status, offer],
  )
  const song = useCallback((at: number) => albumSong(albums![at]), [albums])
  const menu = useCallback((at: number) => albumTarget({ name: albums![at].album_name, artist: albums![at].album_artist }), [albums])
  const openIn = (list: AlbumInfo[]) => (at: number) => setOpen({ name: list[at].album_name, by: list[at].album_artist })

  if (open) {
    // an album the menu asked for may be one the search hides: it stands among all of them then
    for (const list of [albums, ordered]) {
      const at = list?.findIndex((album) => album.album_name === open.name && (open.by == null || album.album_artist === open.by)) ?? -1
      if (list && at >= 0) return <AlbumPage albums={list} at={at} onAlbum={openIn(list)} onBack={() => setOpen(null)} />
    }
  }

  const some = !!albums?.length

  return (
    <div className="mix" data-flat={flat || undefined} data-waiting={waits || undefined}>
      <CoverWall
        named
        wall={wall}
        gray={slow ? counted : 0}
        layOut={albumLayout}
        memory={memory}
        header={
          <ViewHeader
            title="Albums"
            count={albums && all?.length ? `${albums.length.toLocaleString()} ${albums.length === 1 ? "album" : "albums"}` : undefined}
            pending={waits}
            onPlay={some ? () => void playAlbums(albums) : undefined}
            onShuffle={some ? () => void playAlbums(albums, { shuffle: true }) : undefined}
            shuffleLabel="Shuffle albums"
            search={{ value: find, onChange: setFind, placeholder: "Search albums and artists..." }}
            tools={
              <SortTool value={order} chosen={ALBUM_ORDERS.find((o) => o.value === order)!.label} options={ALBUM_ORDERS} onChange={setOrder} />
            }
          />
        }
        onHead={setHeadHeight}
        label={label}
        song={song}
        menu={menu}
        onPress={(at) => openIn(albums!)(at)}
        onPlay={(at) => void playAlbum(albums![at])}
      />
      {all && all.length > 0 && !some && (
        <Nothing className="mix-nothing" style={{ top: headHeight }} place={{ kind: "search", query: find }} onAction={() => setFind("")} />
      )}
      {(error || all?.length === 0) && (
        <Nothing
          className="mix-nothing"
          style={{ top: headHeight }}
          place={error ? { kind: "unreadable", what: "albums" } : { kind: "albums" }}
          onAction={() => (error ? setAttempt((n) => n + 1) : useImportStore.getState().openDialog(() => setAttempt((n) => n + 1)))}
        />
      )}
    </div>
  )
}
