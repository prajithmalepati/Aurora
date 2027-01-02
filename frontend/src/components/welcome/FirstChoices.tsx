/* What a first start begins with: a song somebody has in mind, and under it the music they have already.
   Songs come from YouTube, through a yt-dlp the listener gets here when it is missing. */
import { useEffect, useEffectEvent, useRef, useState, type SubmitEvent } from "react"
import { Cloud, FolderPlus, ListMusic, Search } from "lucide-react"
import { LinkForm } from "@/components/settings/LinkForm"
import { MoveInDialog } from "@/components/settings/MoveInDialog"
import { AboutYtDlpFile } from "@/components/settings/YtDlpFile"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { GetYtDlp } from "@/components/youtube/GetYtDlp"
import { lookAtLink, type Found } from "@/lib/moveIn"
import { usePhone } from "@/lib/phone"
import type { Addon } from "@/types"
import { hear, openNewest } from "./hear"

const isLink = (words: string) => /^https?:\/\/\S+$/i.test(words)

/** What waits for yt-dlp: a song by its words, or a playlist that came in. */
type Wish = { words: string } | { playlist: true }

interface FirstProps {
  source: Addon
  onFolder: () => void
  onServer: () => void
  /** ends the first start */
  leave: () => void
}

export function FirstChoices({ source, onFolder, onServer, leave }: FirstProps) {
  const field = useRef<HTMLInputElement>(null)
  const phone = usePhone()
  const [wish, setWish] = useState<Wish | null>(null)
  const [asksLink, setAsksLink] = useState(false)
  const [found, setFound] = useState<Found | null>(null)
  const [reading, setReading] = useState(false)
  const [wrong, setWrong] = useState("")

  const grant = useEffectEvent((what: Wish) => {
    leave()
    void ("words" in what ? hear(source, what.words) : openNewest(source))
  })
  // eslint-disable-next-line aurora/no-new-effect -- yt-dlp comes from outside, by whichever way the listener takes
  useEffect(() => {
    if (wish && source.ready) grant(wish)
  }, [wish, source.ready])

  const submit = async (e: SubmitEvent) => {
    e.preventDefault()
    const words = field.current?.value.trim() ?? ""
    setWrong("")
    if (words.length < 2) return field.current?.focus()
    if (!isLink(words)) return setWish({ words })
    setReading(true)
    try {
      setFound(await lookAtLink(words))
    } catch (err) {
      setWrong(err instanceof Error ? err.message : "The list could not be read")
    } finally {
      setReading(false)
    }
  }

  return (
    <>
      <form className="first-ask" onSubmit={(e) => void submit(e)}>
        <label htmlFor="first-words">What do you want to hear?</label>
        <div className="first-field">
          <Search size={20} strokeWidth={1.75} aria-hidden="true" />
          <input
            ref={field} id="first-words" type="text" autoFocus={!phone} autoComplete="off" spellCheck={false} enterKeyHint="search" maxLength={300}
            placeholder="Song, artist or playlist link" onChange={() => wrong && setWrong("")}
          />
          <button className="btn-go" disabled={reading}>{reading ? "Reading…" : "Play"}</button>
        </div>
        {wrong && <p role="alert" className="set-warn">{wrong}</p>}
      </form>
      <div className="first-ways">
        <button className="first-folder" onClick={onFolder}><FolderPlus size={18} strokeWidth={1.75} aria-hidden="true" />Your music folder</button>
        <button onClick={() => setAsksLink(true)}><ListMusic size={18} strokeWidth={1.75} aria-hidden="true" />Bring a playlist</button>
        <button onClick={onServer}><Cloud size={18} strokeWidth={1.75} aria-hidden="true" />Server or cloud</button>
      </div>

      <Dialog open={asksLink} onOpenChange={setAsksLink}>
        <DialogContent className="dialog max-w-[520px]">
          <DialogHeader>
            <DialogTitle>Bring a playlist</DialogTitle>
            <DialogDescription>Paste the link of a public playlist on Spotify, Deezer, Apple Music or YouTube. You need no account.</DialogDescription>
          </DialogHeader>
          <LinkForm onFound={(what) => { setAsksLink(false); setFound(what) }} />
        </DialogContent>
      </Dialog>
      {found && <MoveInDialog found={found} onClose={() => setFound(null)} onDone={() => { setFound(null); setWish({ playlist: true }) }} />}
      <Dialog open={wish !== null && !source.ready} onOpenChange={(open) => { if (!open) setWish(null) }}>
        <DialogContent className="dialog max-w-[520px]">
          <DialogHeader>
            <DialogTitle>{wish && "words" in wish ? `Play “${wish.words}”` : "Play your playlist"}</DialogTitle>
            <DialogDescription>
              {source.file
                ? <AboutYtDlpFile version={source.file.version} />
                : <>Aurora plays songs from YouTube through yt-dlp, a free program that does not come with Aurora. {source.can_install ? "Windows gets it for you, about 70 MB, only this once." : "You install it once."}</>}
            </DialogDescription>
          </DialogHeader>
          <GetYtDlp source={source} />
        </DialogContent>
      </Dialog>
    </>
  )
}
