/* One album: its cover above, its songs below. */
import { useEffect, useMemo, useState } from "react"
import { ChevronLeft, Music } from "lucide-react"
import { KeptCount } from "@/components/kept/KeptCount"
import { ViewHeader } from "@/components/layout/ViewHeader"
import { albumTarget } from "@/components/menu/targets"
import { openWith } from "@/components/shelf/openWith"
import { SongTable } from "@/components/songs/SongTable"
import { Skeleton } from "@/components/ui/skeleton"
import { shuffled } from "@/lib/shuffled"
import { useStage } from "@/night/stage"
import { OVER, SIDE_PANEL, TICKS } from "@/lib/openLayers"
import { useSorted } from "@/lib/useSorted"
import { duration } from "@/mix/wall"
import { isPlayable, usePlayerStore } from "@/stores/playerStore"
import { useLearnt } from "@/stores/soughtStore"
import type { AlbumInfo, Song } from "@/types"
import { fetchAlbum } from "./fetchAlbum"

/** Escape and Alt+Left go back, where nothing else is open to take them. */
function useBackKeys(onBack: () => void) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const back = e.key === "Escape" || (e.altKey && e.key === "ArrowLeft")
      if (!back || useStage.getState().lifted) return
      // a dialog, a menu, a panel, rows being ticked or songs being dragged have it first
      if (document.querySelector(`${OVER}, ${TICKS}, ${SIDE_PANEL}, [data-song-drag]`)) return
      // and so has a box being typed into
      if ((e.target as HTMLElement).closest?.("input, textarea")) return
      e.preventDefault()
      onBack()
    }
    // before the others: what they close on this press still counts as open
    window.addEventListener("keydown", onKey, true)
    return () => window.removeEventListener("keydown", onKey, true)
  }, [onBack])
}

interface AlbumPageProps {
  albums: AlbumInfo[]
  at: number
  onAlbum: (at: number) => void
  onBack: () => void
}

export function AlbumPage({ albums, at, onAlbum, onBack }: AlbumPageProps) {
  const album = albums[at]
  const [read, setRead] = useState<{ key: string; songs: Song[]; error: string | null } | null>(null)
  const playSong = usePlayerStore((s) => s.playSong)
  useBackKeys(onBack)

  // two albums can share a name: what is read belongs to the name and the artist
  const key = JSON.stringify([album.album_name, album.album_artist])
  useEffect(() => {
    let over = false
    fetchAlbum(album.album_name, album.album_artist).then(
      (songs) => !over && setRead({ key, songs, error: null }),
      (reason: Error) => !over && setRead({ key, songs: [], error: reason.message }),
    )
    return () => {
      over = true
    }
  }, [album, key])

  const here = read?.key === key ? read : null
  const given = useLearnt(useMemo(() => here?.songs ?? [], [here]))
  const { songs, sorting } = useSorted(given, key)
  const playable = useMemo(() => songs.filter(isPlayable), [songs])
  const from = { kind: "album", name: album.album_name, by: album.album_artist } as const
  const playAll = (list: Song[]) => playSong(list[0], list, null, undefined, from)

  return (
    <div className="album-page pb-4">
      <ViewHeader
        above={
          <button onClick={onBack} aria-label="Back to Albums" title="Back to Albums" className="shelf-back">
            <ChevronLeft className="h-5 w-5" strokeWidth={2} aria-hidden="true" />
          </button>
        }
        title={album.album_name}
        menu={() =>
          albumTarget({
            name: album.album_name,
            artist: album.album_artist,
            onAlbumPage: true,
            load: here ? () => Promise.resolve(songs) : undefined,
          })
        }
        count={
          <>
            {`${album.album_artist}, ${album.song_count} ${album.song_count === 1 ? "song" : "songs"}, ${duration(album.total_duration)}`}
            <KeptCount of={{ album: album.album_name, artist: album.album_artist }} />
          </>
        }
        onPlay={playable.length ? () => playAll(playable) : undefined}
        onShuffle={playable.length ? () => playAll(shuffled(playable)) : undefined}
        pending={!here}
        shelf={{
          albums,
          at,
          onAlbum,
          onOpen: () => {
            const current = usePlayerStore.getState().currentSong
            const on = current && playable.find((s) => s.id === current.id)
            if (!on && playable.length) playAll(playable)
            if (on || playable.length) openWith((on ?? playable[0]).id)
          },
        }}
      />
      <div className="px-4">
        {here?.error ? (
          <div className="flex flex-col items-center justify-center py-16 gap-3">
            <Music className="h-8 w-8 text-[var(--text-3)]" strokeWidth={1.5} />
            <p className="text-[13px] text-[var(--danger)]">{here.error}</p>
          </div>
        ) : here ? (
          <SongTable
            columnContext="album"
            songs={songs}
            loading={false}
            error={null}
            onPlay={(song) => playSong(song, songs, null, undefined, from)}
            {...sorting}
            showSort={false}
            disableInfiniteScroll
          />
        ) : (
          <div className="space-y-2" aria-hidden="true">
            {Array.from({ length: Math.min(8, album.song_count) }, (_, i) => (
              <Skeleton key={i} className="h-12 w-full rounded-md" />
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
