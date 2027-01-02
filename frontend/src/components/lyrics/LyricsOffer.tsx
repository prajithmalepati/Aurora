import { useEffect } from "react"
import { useLyricsAddressStore, useLyricsHost } from "@/stores/lyricsAddressStore"
import { useSettingsStore } from "@/stores/settingsStore"
import type { Lyrics } from "@/types/lyrics"

interface Props {
  lyrics: Lyrics | null
  online: boolean
  looking: boolean
}

/** What stands under words that cannot follow the song, or where there are none. */
export function LyricsOffer({ lyrics, online, looking }: Props) {
  const host = useLyricsHost()
  useEffect(() => void useLyricsAddressStore.getState().load(), [])
  // what the listener chose is not looked for again
  if (lyrics?.synced?.length || (lyrics?.source && ["chosen", "typed", "refused"].includes(lyrics.source))) return null
  const words = !!lyrics?.plain
  if (online) {
    const line = looking
      ? words ? "Looking for timed lyrics…" : "Looking for lyrics…"
      : lyrics?.failed ? `Couldn't reach ${host}.` : words ? "Nobody has timed these lyrics yet, so they can't follow the song." : null
    return <div className="lyrics-offer" role="status">{line && <p>{line}</p>}</div>
  }
  return (
    <div className="lyrics-offer">
      {words && <p>These lyrics have no timing, so they can't follow the song.</p>}
      <button type="button" className="btn-sec" onClick={() => useSettingsStore.getState().setLyricsOnlineLookup(true)}>
        {words ? "Find timed lyrics online" : "Find lyrics online"}
      </button>
      <p>Sends only the title, artist, album and length to {host}</p>
    </div>
  )
}
