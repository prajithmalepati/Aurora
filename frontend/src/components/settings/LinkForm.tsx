import { useState } from "react"
import { lookAtLink, type Found } from "@/lib/moveIn"

/** The address of a playlist elsewhere; `onFound` gets what it holds. */
export function LinkForm({ onFound }: { onFound: (found: Found) => void }) {
  const [busy, setBusy] = useState(false)
  /** why the link did not work */
  const [wrong, setWrong] = useState("")
  const read = async (url: string) => {
    if (busy || !url.trim()) return
    setBusy(true)
    setWrong("")
    try {
      onFound(await lookAtLink(url.trim()))
    } catch (e) {
      setWrong(e instanceof Error ? e.message : "The list could not be read")
    } finally {
      setBusy(false)
    }
  }
  return (
    <form className="set-form" onSubmit={(e) => { e.preventDefault(); void read(String(new FormData(e.currentTarget).get("link"))) }}>
      <input name="link" type="text" inputMode="url" autoFocus autoComplete="off" spellCheck={false} className="field" placeholder="https://open.spotify.com/playlist/…" aria-label="Link to a playlist" />
      <button className="btn-go btn-sm" disabled={busy}>{busy ? "Reading…" : "Look at it"}</button>
      {wrong && <p role="alert" className="set-warn">{wrong}</p>}
    </form>
  )
}
