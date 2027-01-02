/* What the listener can do when the words are wrong, held back or not there. */
import { toast } from "@/lib/toast"
import { errorMessage } from "@/lib/errorMessage"
import { keptId, showAnyway, takeBackChoice } from "@/stores/lyricsChoiceStore"
import { useMenu } from "@/stores/menuStore"
import { usePlayerStore } from "@/stores/playerStore"
import type { HeldBack } from "./useSongLyrics"
import type { Lyrics } from "@/types/lyrics"

const said = (e: unknown) => toast.error(errorMessage(e) ?? "That did not work")

/** Opens the search for the words of the song that plays. */
export function FixLyrics({ wrong = false }: { wrong?: boolean }) {
  const song = usePlayerStore((s) => s.currentSong)
  if (!song || (song.id < 0 && !song.external_id)) return null
  const open = async () => useMenu.setState({ dialog: { kind: "lyrics", song: { ...song, id: await keptId(song.id) } } })
  return (
    <button type="button" className={`${wrong ? "btn-quiet" : "btn-sec"} btn-sm`} onClick={() => void open().catch(said)}>
      {wrong ? "Wrong lyrics?" : "Find them yourself"}
    </button>
  )
}

/** Under `nothingHere`. */
export function NothingHereWays({ songId, lyrics, heldBack }: { songId: number; lyrics: Lyrics | null; heldBack: HeldBack | null }) {
  return (
    <div className="lyrics-ways">
      {heldBack && <button type="button" className="btn-sec btn-sm" onClick={() => void showAnyway(songId).catch(said)}>Show them anyway</button>}
      {lyrics?.source === "refused" && <button type="button" className="btn-sec btn-sm" onClick={() => void takeBackChoice(songId).catch(said)}>Look again</button>}
      <FixLyrics />
    </div>
  )
}
