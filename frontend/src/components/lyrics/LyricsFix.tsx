/* What the listener can do when the words are wrong, held back or not there. */
import { toast } from "@/lib/toast"
import { errorMessage } from "@/lib/errorMessage"
import { isGuest } from "@/lib/guestSongs"
import { showAnyway, takeBackChoice } from "@/stores/lyricsChoiceStore"
import { useMenu } from "@/stores/menuStore"
import { usePlayerStore } from "@/stores/playerStore"
import type { HeldBack } from "./useSongLyrics"
import type { Lyrics } from "@/types/lyrics"

const said = (e: unknown) => toast.error(errorMessage(e) ?? "That did not work")

/** Opens the search for a song of the library; any other has nowhere to keep a choice. */
export function FixLyrics({ wrong = false }: { wrong?: boolean }) {
  const song = usePlayerStore((s) => s.currentSong)
  if (!song || isGuest(song)) return null
  return (
    <button type="button" className={`${wrong ? "btn-quiet" : "btn-sec"} btn-sm`} onClick={() => useMenu.setState({ dialog: { kind: "lyrics", song } })}>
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
