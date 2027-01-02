import { useEffect, useState } from "react"
import { api } from "@/lib/api"
import { isGuest } from "@/lib/guestSongs"
import { useLyricsChoices } from "@/stores/lyricsChoiceStore"
import { usePlayerStore } from "@/stores/playerStore"
import { useSettingsStore } from "@/stores/settingsStore"
import type { Song } from "@/types"
import type { Lyrics } from "@/types/lyrics"

/** `lyrics` is null when the request itself failed. */
type Held = { songId: number; online: boolean; lyrics: Lyrics | null }

/** Words that were found, but in the letters of another language. */
export type HeldBack = { language: string | null | undefined }

const EARLY_MS = 250
const NO_WORDS: Lyrics = { source: null, synced: null, plain: null }

/** Where the words of a song are asked for. One that is not in the library is asked about with its names. */
function placeOf(song: Song): string {
  if (!isGuest(song)) return `/songs/${song.id}/lyrics`
  const names = new URLSearchParams({ title: song.title, artist: song.artist })
  if (song.album) names.set("album", song.album)
  if (song.duration) names.set("duration", String(song.duration))
  // what the listener chose for it is kept under these
  if (song.external_id) {
    names.set("source", song.source)
    names.set("external_id", song.external_id)
  }
  return `/lyrics/outside?${names}`
}

/** The words of a song while they are on screen. */
export function useSongLyrics(songId: number | undefined, open: boolean) {
  const online = useSettingsStore((s) => s.lyricsOnlineLookup)
  const revision = useLyricsChoices((s) => s.revision)
  const anyway = useLyricsChoices((s) => s.anyway)
  const [held, setHeld] = useState<Held | null>(null)
  // lyrics are asked for by these: a song renamed in "Edit details" is asked about again
  const words = usePlayerStore(({ currentSong: s }) =>
    s && s.id === songId ? JSON.stringify([s.title, s.artist, s.album, s.album_artist]) : "")
  const place = usePlayerStore(({ currentSong: s }) => (s && s.id === songId ? placeOf(s) : `/songs/${songId}/lyrics`))

  useEffect(() => {
    if (!open || songId === undefined) return
    let current = true
    const gone = new AbortController()
    const ask = (lookUp: boolean) => api.get<{ data: Lyrics }>(`${place}${lookUp ? `${place.includes("?") ? "&" : "?"}online=1` : ""}`, gone.signal)
    // the words in the file do not wait for a slow answer from the internet
    const early = online
      ? setTimeout(() => {
          const show = ({ data }: { data: Lyrics }) => {
            if (current && (data.plain || data.synced?.length)) setHeld((was) => (was?.songId === songId ? was : { songId, online: false, lyrics: data }))
          }
          void ask(false).then(show, () => {})
        }, EARLY_MS)
      : undefined
    void ask(online).then(
      (r) => {
        clearTimeout(early)
        if (current) setHeld({ songId, online, lyrics: r.data })
      },
      // what is on the screen stays
      () => current && setHeld((was) => (was?.songId === songId && was.lyrics
        ? { songId, online, lyrics: { ...was.lyrics, failed: true } }
        : { songId, online, lyrics: null })),
    )
    return () => {
      current = false
      gone.abort()
      clearTimeout(early)
    }
  }, [songId, open, online, words, place, revision])

  const same = held?.songId === songId ? held : null
  const heldBack: HeldBack | null = same?.lyrics?.source === "lrclib_other" && anyway !== songId ? { language: same.lyrics.language } : null
  return {
    loaded: same !== null,
    lyrics: heldBack ? NO_WORDS : same?.lyrics ?? null,
    heldBack,
    online,
    // the lookup was just turned on: the words here are from before it
    looking: online && same?.online === false,
  }
}
