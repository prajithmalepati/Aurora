import { useState } from "react"
import { useLyricsAddressStore } from "@/stores/lyricsAddressStore"

/** Where lyrics are looked up. What was typed stays until it has worked. */
export function LyricsAddressForm({ onDone }: { onDone: () => void }) {
  const address = useLyricsAddressStore((s) => s.address)
  const [typed, setTyped] = useState(address ?? "")
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)

  const submit = async (e: React.SubmitEvent) => {
    e.preventDefault()
    setBusy(true)
    setProblem(null)
    try {
      await useLyricsAddressStore.getState().save(typed.trim() || null)
      onDone()
    } catch (e) {
      setProblem(e instanceof Error ? e.message : "The address could not be saved")
    } finally {
      setBusy(false)
    }
  }

  return (
    <form className="set-form" onSubmit={submit}>
      <input
        className="field" type="text" inputMode="url" autoComplete="off" autoFocus placeholder="https://lrclib.net" aria-label="Look up lyrics at"
        value={typed} onChange={(e) => setTyped(e.target.value)} disabled={busy}
      />
      <button className="btn-go btn-sm" disabled={busy}>Save</button>
      <button type="button" className="btn-sec btn-sm" onClick={onDone}>Cancel</button>
      {problem && <p className="set-warn" role="alert">{problem}</p>}
    </form>
  )
}
