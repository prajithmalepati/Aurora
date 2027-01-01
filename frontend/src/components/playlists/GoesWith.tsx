/* Under the songs of a playlist: others that go with them, each with the reason, and one press away from being in it. */
import { useCallback, useEffect, useMemo, useState } from "react"
import { Plus, RefreshCw } from "lucide-react"
import { menuProps } from "@/components/menu/menuProps"
import { songsTarget } from "@/components/menu/targets"
import { AlbumArt } from "@/components/songs/AlbumArt"
import { displayArtist } from "@/lib/displayArtist"
import { goesWith, goesWithOnYouTube, whyWords, type Fitting } from "@/lib/goesWith"
import { isGuest } from "@/lib/guestSongs"
import { onPressKeys } from "@/lib/pressKeys"
import { isPlayable, usePlayerStore } from "@/stores/playerStore"
import { usePlaylistStore } from "@/stores/playlistStore"
import { useReadySource, useYouTubeStore } from "@/stores/youtubeStore"
import type { PlaylistSong, Song } from "@/types"
import "./goesWith.css"

const ROWS = 5
const fromLibrary = (playlist: number, ids: number[]) => goesWith(ids, { playlist, limit: 40 })

type Place = "library" | "youtube"

export function GoesWith({ playlistId, songs }: { playlistId: number; songs: PlaylistSong[] }) {
  const source = useReadySource()
  const [place, setPlace] = useState<Place>("library")
  const [found, setFound] = useState<Fitting[] | "asking" | "failed">("asking")
  const [from, setFrom] = useState(0)
  const [adding, setAdding] = useState<number | null>(null)
  const addSongToPlaylist = usePlaylistStore((s) => s.addSongToPlaylist)
  const playSong = usePlayerStore((s) => s.playSong)

  const ask = useCallback((where: Place, source: string | null) => {
    let over = false
    const { activePlaylist } = usePlaylistStore.getState()
    const there = activePlaylist?.id === playlistId ? activePlaylist.songs : []
    const answer = where === "youtube" && source ? goesWithOnYouTube(source, there) : fromLibrary(playlistId, there.map((s) => s.id))
    answer.then((songs) => !over && setFound(songs), () => !over && setFound("failed"))
    return () => void (over = true)
  }, [playlistId])
  // eslint-disable-next-line aurora/no-new-effect -- asks the server, once for a playlist
  useEffect(() => ask("library", null), [ask])

  const left = useMemo(() => {
    const here = new Set(songs.map((s) => s.id))
    return Array.isArray(found) ? found.filter(({ song }) => !here.has(song.id) && isPlayable(song)) : []
  }, [found, songs])
  const shown = left.slice(from, from + ROWS)

  const turnTo = (where: Place) => {
    setPlace(where)
    setFound("asking")
    setFrom(0)
    ask(where, source)
  }
  const more = () => {
    if (from + ROWS < left.length) setFrom(from + ROWS)
    else if (place === "youtube") turnTo(place)
    else setFrom(0)
  }
  const play = (song: Song) => playSong(song, left.map((one) => one.song))
  const add = async (song: Song) => {
    setAdding(song.id)
    try {
      const mine = isGuest(song) ? await useYouTubeStore.getState().addToLibrary(song, { quiet: true }) : song
      if (!mine) return
      await addSongToPlaylist(playlistId, mine.id)
      if (mine !== song) setFound((was) => (Array.isArray(was) ? was.filter((one) => one.song !== song) : was))
      if (from > 0 && from >= left.length - 1) setFrom(Math.max(0, from - ROWS))
    } catch {
      // the store has said it
    } finally {
      setAdding(null)
    }
  }

  const nothing = Array.isArray(found) && !left.length
  // while it is asked for the first time, and where nothing can be had, the page ends with the songs
  if (!source && !left.length) return null
  if (place === "library" && found === "asking") return null
  return (
    <section className="goes" aria-label="Goes with this playlist">
      <div className="goes-head">
        <h2 className="sec-title">Goes with this playlist</h2>
        {source && (
          <button type="button" className="btn-quiet btn-sm" onClick={() => turnTo(place === "library" ? "youtube" : "library")}>
            {place === "library" ? "Look on YouTube" : "From my library"}
          </button>
        )}
        {(left.length > ROWS || (place === "youtube" && !nothing)) && (
          <button type="button" className="btn-quiet btn-sm" disabled={found === "asking"} onClick={more}>
            <RefreshCw className="h-4 w-4" aria-hidden="true" />
            Others
          </button>
        )}
      </div>
      {found === "asking" && <p role="status">Asking YouTube…</p>}
      {found === "failed" && <p role="status">{place === "youtube" ? "YouTube did not answer." : "Your library could not be read."}</p>}
      {nothing && <p role="status">{place === "youtube" ? "YouTube has nothing else for it." : "Nothing in your library goes with it yet."}</p>}
      <ul>
        {shown.map(({ song, why }) => (
          <li key={song.id}>
            <div className="goes-row" role="button" tabIndex={0} aria-label={`Play ${song.title}`} onClick={() => play(song)} {...menuProps(() => songsTarget([song]))} onKeyDown={(e) => onPressKeys(e, () => play(song))}>
              <AlbumArt song={song} size="sm" className="rounded-sm" />
              <span className="goes-words">
                <span className="goes-name">
                  <b>{song.title}</b>
                  <span>{displayArtist(song)}</span>
                </span>
                {why && <span className="goes-why">{whyWords(why)}</span>}
              </span>
            </div>
            <button type="button" className="btn-quiet btn-icon" title="Add to this playlist" aria-label={`Add ${song.title} to this playlist`} disabled={adding !== null} onClick={() => void add(song)}>
              <Plus className="h-4 w-4" />
            </button>
          </li>
        ))}
      </ul>
    </section>
  )
}
