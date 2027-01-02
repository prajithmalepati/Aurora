import { useState } from "react"
import { KeptLimit } from "@/components/kept/KeptRow"
import { sizeWords } from "@/components/kept/words"
import { device, onAndroid } from "@/lib/android"
import { errorMessage } from "@/lib/errorMessage"
import { toast } from "@/lib/toast"
import { useKept } from "@/stores/keptStore"
import { keepPlayed, lookAtPlayed, movePlayed, usePlayed } from "@/stores/playedStore"
import { Action, Switch } from "../controls"
import type { DrawnSetting } from "./useConnections"

const NAME = "Save songs I've played"

/** Songs from YouTube that are saved as files once they have played. */
export function useKeepPlayed(): DrawnSetting[] {
  const status = usePlayed((s) => s.status)
  const [busy, setBusy] = useState(false)
  if (!status) return []
  const { on, songs, bytes, limit, full, folder, reachable } = status
  const change = async (how: () => Promise<void>) => {
    setBusy(true)
    try {
      await how()
    } catch (e) {
      toast.error(errorMessage(e) ?? "This could not be changed")
    } finally {
      setBusy(false)
    }
  }
  const toggle = () => change(() => keepPlayed(!on))
  const chooseFolder = async () => {
    const { open } = await import("@tauri-apps/plugin-dialog")
    const path = await open({ directory: true })
    if (path) await change(() => movePlayed(path))
  }
  const setLimit = async (gb: number | null) => {
    await useKept.getState().setLimit(gb)
    await lookAtPlayed()
  }
  const saved = songs === 0 ? "Nothing is saved yet." : `${songs.toLocaleString()} ${songs === 1 ? "song" : "songs"}, ${sizeWords(bytes)}.`
  const row: DrawnSetting = {
    id: "keep-played", group: "connections", section: "YouTube", name: NAME,
    words: "youtube keep kept save saved download file mp3 opus offline without internet connection download storage space limit gb",
    line: on
      ? <>{saved} {full ? "The space is full: no more are saved until you allow more." : songs === 0 ? "A song becomes a file once it has played." : `They stay on this ${device} when you switch this off.`}</>
      : onAndroid
        ? <>A song from one of your playlists or your library then plays again without internet and without yt-dlp.</>
        : <>A song from one of your playlists or your library becomes a music file, with its title, artist, album and cover. It plays in any player, and here without internet.</>,
    press: busy ? undefined : () => void toggle(),
    control: (
      <>
        {on && <KeptLimit limit={limit} onChange={(gb) => void setLimit(gb)} />}
        <Switch label={NAME} on={on} busy={busy} onChange={() => void toggle()} />
      </>
    ),
  }
  // a phone lets Aurora write in its own folder only
  if (!on || onAndroid) return [row]
  return [row, {
    id: "keep-played-folder", group: "connections", section: "YouTube", name: "Folder for these songs",
    words: "youtube keep kept save saved files offline folder location path drive disk move where saved",
    line: reachable ? folder : <>{folder} cannot be reached. Until it can, songs play from YouTube and none are saved.</>,
    control: "__TAURI_INTERNALS__" in window ? <Action busy={busy} onClick={() => void chooseFolder()}>Change</Action> : null,
  }]
}
