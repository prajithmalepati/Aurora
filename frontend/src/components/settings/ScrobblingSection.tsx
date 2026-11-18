import { useCallback, useEffect, useState } from "react"
import { scrobbleApi } from "@/lib/scrobbleApi"
import type { ScrobbleProviderStatus } from "@/types/scrobble"

const NAMES: Record<string, string> = { listenbrainz: "ListenBrainz", lastfm: "Last.fm" }

const inputClass =
  "flex-1 bg-white/[0.06] border border-[var(--aurora-rim)] rounded-lg px-3 py-2 text-[13px] text-[var(--aurora-text)] placeholder:text-[var(--aurora-text-tertiary)] outline-none focus:border-[var(--aurora-accent-interactive)]/50 transition-colors disabled:opacity-50"
const primaryStyle = { background: "var(--aurora-accent-interactive)", color: "var(--aurora-slate)" }

function formatLastSuccess(ts: number | null): string {
  return ts ? `Last sent ${new Date(ts * 1000).toLocaleString()}` : "Nothing sent yet"
}

interface RowProps {
  status: ScrobbleProviderStatus
  busy: boolean
  error: string | null
  onConnect: (provider: string, a: string, b?: string) => Promise<boolean> | void
  onDisconnect: (provider: string) => void
}

/** One provider row. Stateless apart from its inputs, so it renders without a server. */
export function ScrobbleRow({ status, busy, error, onConnect, onDisconnect }: RowProps) {
  const name = NAMES[status.provider]
  const lastfm = status.provider === "lastfm"
  const [a, setA] = useState("")
  const [b, setB] = useState("")
  const connected = status.connected && status.valid
  const canSubmit = !busy && a.trim() !== "" && (!lastfm || b !== "")
  const submit = async () => {
    if (!canSubmit) return
    const ok = await onConnect(status.provider, a, b)
    if (ok) {
      setA("")
      setB("")
    }
  }

  return (
    <div className="px-5 py-4 border-t border-[var(--aurora-rim)]">
      <p className="text-[14px] text-[var(--aurora-text)] font-medium">{name}</p>
      <p className="text-[12px] text-[var(--aurora-text-secondary)] mt-0.5">
        Sends the title, artist, album and time of songs you finish listening to
      </p>
      {!status.available ? (
        <p className="text-[12px] text-[var(--aurora-text-tertiary)] mt-3">Not available in this build</p>
      ) : connected ? (
        <div className="mt-3 flex items-center justify-between gap-3">
          <div className="text-[12px] text-[var(--aurora-text-secondary)]">
            <p>Connected as {status.user_name}</p>
            <p className="text-[var(--aurora-text-tertiary)]">
              {status.pending} waiting to send · {formatLastSuccess(status.last_success_at)}
            </p>
          </div>
          <button
            onClick={() => onDisconnect(status.provider)}
            disabled={busy}
            className="px-3 py-2 rounded-lg text-[12px] font-medium bg-white/[0.06] text-[var(--aurora-text)] disabled:opacity-40"
          >
            Disconnect
          </button>
        </div>
      ) : (
        <div className="mt-3">
          {status.connected && !status.valid && (
            <p className="text-[12px] text-[var(--aurora-text-secondary)] mb-2">
              {name} rejected the saved login. Reconnect to resume sending
              {status.pending > 0 ? ` (${status.pending} waiting)` : ""}.
            </p>
          )}
          <div className="flex gap-2">
            {lastfm && (
              <input
                type="text"
                autoComplete="off"
                placeholder="Username"
                value={a}
                onChange={(e) => setA(e.target.value)}
                disabled={busy}
                className={inputClass}
              />
            )}
            <input
              type="password"
              autoComplete="off"
              placeholder={lastfm ? "Password" : "User token"}
              value={lastfm ? b : a}
              onChange={(e) => (lastfm ? setB(e.target.value) : setA(e.target.value))}
              onKeyDown={(e) => {
                if (e.key === "Enter") submit()
              }}
              disabled={busy}
              className={inputClass}
            />
            <button
              onClick={submit}
              disabled={!canSubmit}
              className="px-3 py-2 rounded-lg text-[12px] font-medium transition-colors disabled:opacity-40"
              style={primaryStyle}
            >
              {status.connected ? "Reconnect" : "Connect"}
            </button>
          </div>
          {error && <p className="text-[12px] text-[var(--aurora-danger)] mt-2">{error}</p>}
        </div>
      )}
    </div>
  )
}

/** Scrobbling providers: connect, status, disconnect. */
export function ScrobblingSection() {
  const [rows, setRows] = useState<ScrobbleProviderStatus[]>([])
  const [busy, setBusy] = useState<string | null>(null)
  const [errors, setErrors] = useState<Record<string, string | null>>({})

  const refresh = useCallback(async () => {
    try {
      setRows(await scrobbleApi.status())
    } catch {
      // settings stay usable without the status
    }
  }, [])

  useEffect(() => {
    refresh()
    const id = setInterval(refresh, 15000)
    return () => clearInterval(id)
  }, [refresh])

  const connect = async (provider: string, a: string, b?: string): Promise<boolean> => {
    setBusy(provider)
    setErrors((e) => ({ ...e, [provider]: null }))
    try {
      if (provider === "lastfm") await scrobbleApi.connectLastFm(a.trim(), b ?? "")
      else await scrobbleApi.connectListenBrainz(a.trim())
      await refresh()
      return true
    } catch (err) {
      setErrors((e) => ({ ...e, [provider]: err instanceof Error ? err.message : "Could not connect" }))
      return false
    } finally {
      setBusy(null)
    }
  }

  const disconnect = async (provider: string) => {
    setBusy(provider)
    try {
      await scrobbleApi.disconnect(provider)
      await refresh()
    } catch (err) {
      setErrors((e) => ({ ...e, [provider]: err instanceof Error ? err.message : "Could not disconnect" }))
    } finally {
      setBusy(null)
    }
  }

  if (rows.length === 0) return null
  return (
    <>
      {rows.map((s) => (
        <ScrobbleRow
          key={s.provider}
          status={s}
          busy={busy === s.provider}
          error={errors[s.provider] ?? null}
          onConnect={connect}
          onDisconnect={disconnect}
        />
      ))}
    </>
  )
}
