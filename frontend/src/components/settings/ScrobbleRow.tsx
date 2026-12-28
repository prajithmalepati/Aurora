import { useState } from "react"
import { hostOf } from "@/stores/lyricsAddressStore"
import type { ScrobbleProviderStatus } from "@/types/scrobble"
import { ago } from "./folderFacts"

const NAMES: Record<string, string> = { listenbrainz: "ListenBrainz", lastfm: "Last.fm" }

interface RowProps {
  status: ScrobbleProviderStatus
  busy: boolean
  error: string | null
  onConnect: (provider: string, a: string, b?: string) => Promise<boolean> | void
  onDisconnect: (provider: string) => void
}

/** One place that keeps what was heard: its state, and the way in. Stateless apart from its fields. */
export function ScrobbleRow({ status, busy, error, onConnect, onDisconnect }: RowProps) {
  const name = NAMES[status.provider]
  const lastfm = status.provider === "lastfm"
  const rejected = status.connected && !status.valid
  const connected = status.connected && status.valid
  const [asked, setAsked] = useState(false)
  const [a, setA] = useState("")
  // the password, or the address; until something is typed that is the one signed in to
  const [typed, setTyped] = useState<string | null>(null)
  const b = typed ?? (lastfm ? "" : status.address ?? "")
  const place = status.address ? hostOf(status.address) : name
  const open = !connected && (asked || rejected || error !== null)
  const ready = !busy && a.trim() !== "" && (!lastfm || b !== "")

  const submit = async (e: React.SubmitEvent) => {
    e.preventDefault()
    if (!ready || !(await onConnect(status.provider, a, b))) return
    setA("")
    setTyped(null)
    setAsked(false)
  }

  return (
    <div className="set-row" data-setting={status.provider}>
      <div className="set-text">
        <p className="set-name">{name}</p>
        <div className="set-line">
          {connected ? (
            <>
              Connected as {status.user_name}{status.address && ` at ${place}`}. {status.pending > 0 && `${status.pending} waiting to send. `}
              {status.last_success_at ? `Last sent ${ago(new Date(status.last_success_at * 1000).toISOString())}` : "Nothing sent yet"}
            </>
          ) : rejected ? (
            <><span className="set-warn">{place} rejected the saved login.</span> Reconnect to go on sending{status.pending > 0 ? ` (${status.pending} waiting)` : ""}.</>
          ) : (
            "Sends title, artist, album and time of what plays, and keeps it once you have heard half of it or 4 minutes"
          )}
        </div>
      </div>
      <div className="set-side">
        {status.connected ? <button type="button" className="btn-sec btn-sm" disabled={busy} onClick={() => onDisconnect(status.provider)}>Disconnect</button>
          : !open && <button type="button" className="btn-sec btn-sm" onClick={() => setAsked(true)}>Connect</button>}
      </div>
      {error && !open && <div className="set-below set-form"><p className="set-warn" role="alert">{error}</p></div>}
      {open && (
        <form className="set-below set-form" onSubmit={submit}>
          {lastfm && <input className="field" type="text" autoComplete="off" autoFocus={asked} placeholder="Username" aria-label="Username" value={a} onChange={(e) => setA(e.target.value)} disabled={busy} />}
          <input
            className="field" type="password" autoComplete="off" autoFocus={asked && !lastfm}
            placeholder={lastfm ? "Password" : "User token"} aria-label={lastfm ? "Password" : "User token"}
            value={lastfm ? b : a} onChange={(e) => (lastfm ? setTyped : setA)(e.target.value)} disabled={busy}
          />
          {!lastfm && (
            <input
              className="field" type="text" inputMode="url" autoComplete="off" placeholder="Your server's address (optional)" aria-label="Server address"
              value={b} onChange={(e) => setTyped(e.target.value)} disabled={busy}
            />
          )}
          <button className="btn-go btn-sm" disabled={!ready}>{status.connected ? "Reconnect" : "Connect"}</button>
          {error && <p className="set-warn" role="alert">{error}</p>}
        </form>
      )}
    </div>
  )
}
