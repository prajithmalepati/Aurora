import { useState } from "react"
import { KeptLimit } from "@/components/kept/KeptRow"
import { sizeWords } from "@/components/kept/words"
import { device } from "@/lib/android"
import { errorMessage } from "@/lib/errorMessage"
import { toast } from "@/lib/toast"
import { useKept } from "@/stores/keptStore"
import { keepPlayed, lookAtPlayed, usePlayed } from "@/stores/playedStore"
import { Switch } from "../controls"
import type { DrawnSetting } from "./useConnections"

/** Songs from YouTube that stay once they have played. */
export function useKeepPlayed(): DrawnSetting[] {
  const status = usePlayed((s) => s.status)
  const [busy, setBusy] = useState(false)
  if (!status) return []
  const { on, songs, bytes, limit } = status
  const toggle = async () => {
    setBusy(true)
    try {
      await keepPlayed(!on)
    } catch (e) {
      toast.error(errorMessage(e) ?? "This could not be changed")
    } finally {
      setBusy(false)
    }
  }
  const setLimit = async (gb: number | null) => {
    await useKept.getState().setLimit(gb)
    await lookAtPlayed()
  }
  const kept = songs === 0 ? "Nothing is kept yet." : `${songs.toLocaleString()} ${songs === 1 ? "song" : "songs"}, ${sizeWords(bytes)}.`
  return [{
    id: "keep-played", group: "connections", section: "YouTube", name: "Keep songs after I've played them",
    words: "youtube keep kept offline without internet connection download storage space limit gb",
    line: on
      ? <>{kept} When the space is full, the ones you have not played for longest make room. Switching this off removes them from this {device}.</>
      : <>A song from one of your playlists or your library then plays again without internet and without yt-dlp.</>,
    press: busy ? undefined : () => void toggle(),
    control: (
      <>
        {on && <KeptLimit limit={limit} onChange={(gb) => void setLimit(gb)} />}
        <Switch label="Keep songs after I've played them" on={on} busy={busy} onChange={() => void toggle()} />
      </>
    ),
  }]
}
