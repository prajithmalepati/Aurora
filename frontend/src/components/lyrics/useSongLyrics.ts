import { useEffect, useState } from "react"
import { api } from "@/lib/api"
import { isGuest } from "@/lib/guestSongs"
import { usePlayerStore } from "@/stores/playerStore"
import { useSettingsStore } from "@/stores/settingsStore"
import type { Lyrics } from "@/types/lyrics"

/** `lyrics` is null when the request itself failed. */
type Held = { songId: number; online: boolean; lyrics: Lyrics | null }

const EARLY_MS = 250

/** Words are looked up for songs of the library only. */
const NONE = { loaded: true, lyrics: { source: null, synced: null, plain: null } as Lyrics, online: true, looking: false }

/** The words of a song while they are on screen. */
export function useSongLyrics(songId: number | undefined, open: boolean) {
  const online = useSettingsStore((s) => s.lyricsOnlineLookup)
  const [held, setHeld] = useState<Held | null>(null)
  // lyrics are asked for by these: a song renamed in "Edit details" is asked about again
  const words = usePlayerStore(({ currentSong: s }) =>
    s && s.id === songId ? JSON.stringify([s.title, s.artist, s.album, s.album_artist]) : "")

  useEffect(() => {
    if (!open || songId === undefined || isGuest({ id: songId })) return
    let current = true
    const ask = (from: string) => api.get<{ data: Lyrics }>(`/songs/${songId}/lyrics${from}`)
    // the words in the file do not wait for a slow answer from the internet
    const early = online
      ? setTimeout(() => {
          const show = ({ data }: { data: Lyrics }) => {
            if (current && (data.plain || data.synced?.length)) setHeld((was) => (was?.songId === songId ? was : { songId, online: false, lyrics: data }))
          }
          void ask("").then(show, () => {})
        }, EARLY_MS)
      : undefined
    void ask(online ? "?online=1" : "").then(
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
      clearTimeout(early)
    }
  }, [songId, open, online, words])

  if (songId !== undefined && isGuest({ id: songId })) return NONE
  const same = held?.songId === songId ? held : null
  return {
    loaded: same !== null,
    lyrics: same?.lyrics ?? null,
    online,
    // the lookup was just turned on: the words here are from before it
    looking: online && same?.online === false,
  }
}
