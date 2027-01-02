import { useRef, useState } from "react"
import { onAndroid } from "@/lib/android"
import { bringInFile, isFromSpotify, lookAtFiles, type Found } from "@/lib/moveIn"
import { toast } from "@/lib/toast"
import { Action } from "./controls"
import { LinkForm } from "./LinkForm"
import { MoveInDialog } from "./MoveInDialog"
import type { Setting } from "./setting"

const saying = (e: unknown) => (e instanceof Error ? e.message : "The list could not be read")

/** Playlists from elsewhere: by a link, from Spotify's download, or from a file. `onDone` is told when some came in. */
export function useMoveIn(onDone?: () => void): { settings: Setting[]; dialogs: React.ReactNode; found: boolean } {
  const file = useRef<HTMLInputElement>(null)
  const download = useRef<HTMLInputElement>(null)
  const [linkOpen, setLinkOpen] = useState(false)
  const [busy, setBusy] = useState<"spotify" | "file" | null>(null)
  const [found, setFound] = useState<Found | null>(null)

  const readFiles = async (e: React.ChangeEvent<HTMLInputElement>, spotify: boolean) => {
    const files = [...(e.target.files ?? [])]
    e.target.value = ""
    if (!files.length) return
    setBusy(spotify ? "spotify" : "file")
    try {
      if (spotify || isFromSpotify(files[0].name)) setFound(await lookAtFiles(files))
      else {
        await bringInFile(files[0])
        onDone?.()
      }
    } catch (err) {
      toast.error(saying(err))
    } finally {
      setBusy(null)
    }
  }

  const askLink = () => setLinkOpen((open) => !open)
  const section = "Playlists from elsewhere"
  return {
    found: found !== null,
    settings: [
      {
        id: "list-link", group: "folders", section, name: "Bring in a playlist by its link",
        line: "A public playlist on Spotify, Deezer, Apple Music or YouTube. You need no account.",
        words: "import paste url address move spotify deezer apple music youtube",
        control: <Action onClick={askLink}>{linkOpen ? "Close" : "Paste a link"}</Action>, press: askLink,
        below: linkOpen ? <LinkForm onFound={(what) => { setFound(what); setLinkOpen(false) }} /> : undefined,
      },
      {
        id: "list-spotify", group: "folders", section, name: "All your Spotify playlists",
        line: "With your liked songs. On Spotify's website, open Account, Account privacy, and ask for your account data. Spotify sends you a ZIP file after a few days.",
        words: "import move download data zip liked songs library yourlibrary json",
        control: <Action busy={busy !== null} onClick={() => download.current?.click()}>{busy === "spotify" ? "Reading…" : "Choose the file"}</Action>, press: () => download.current?.click(),
      },
      {
        id: "list-add", group: "folders", section, name: "Bring in a playlist file", line: "From another player or service: an M3U, M3U8, CSV or JSON file.",
        words: "import m3u csv json", control: <Action busy={busy !== null} onClick={() => file.current?.click()}>{busy === "file" ? "Reading…" : "Choose a file"}</Action>,
        press: () => file.current?.click(),
      },
    ],
    dialogs: (
      <>
        {/* a phone knows files by kind, not by ending, and would gray some of these out; the server says what is no list */}
        <input ref={file} type="file" accept={onAndroid ? undefined : ".m3u,.m3u8,.csv,.tsv,.json,.zip"} className="hidden" onChange={(e) => void readFiles(e, false)} />
        <input ref={download} type="file" multiple accept={onAndroid ? undefined : ".zip,.json"} className="hidden" onChange={(e) => void readFiles(e, true)} />
        {found && <MoveInDialog found={found} onClose={() => setFound(null)} onDone={() => { setFound(null); onDone?.() }} />}
      </>
    ),
  }
}
