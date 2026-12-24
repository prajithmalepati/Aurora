import { useRef, useState, type FormEvent } from "react"
import { X } from "lucide-react"
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { travelsUnprotected } from "@/lib/homeNetwork"
import { toast } from "@/lib/toast"
import { counted, removalText, STOPPED, useServerStore, type Footprint, type Problem, type SignIn } from "@/stores/serverStore"
import type { Server } from "@/types"
import { ago } from "./folderFacts"

const KINDS: Record<string, string> = { navidrome: "Navidrome", gonic: "gonic", airsonic: "Airsonic", subsonic: "Subsonic" }
/** The sign-in, for a new server or again for `server`. What was typed stays until it has worked. */
function SignInForm({ server, onDone }: { server?: Server; onDone: () => void }) {
  const [url, setUrl] = useState(server?.base_url ?? "")
  const [username, setUsername] = useState(server?.username ?? "")
  const [secret, setSecret] = useState("")
  const [byKey, setByKey] = useState(!!server && server.username === "")
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<Problem | null>(null)
  const [warned, setWarned] = useState<string | null>(null)
  const address = useRef<HTMLInputElement>(null)
  const password = useRef<HTMLInputElement>(null)
  const secretName = byKey ? "API key" : "Password"
  const warning = !server && warned === url
  const ready = !busy && url.trim() !== "" && secret !== "" && (byKey || username !== "")
  // an address cannot be corrected when signing in again, so all of it shows under the secret
  const under = (field: Problem["field"]) => (problem && (server ? "secret" : problem.field) === field ? problem.message : null)

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (!ready) return
    setProblem(null)
    if (!server && travelsUnprotected(url) && !warning) return setWarned(url)
    const form: SignIn = byKey ? { url: url.trim(), api_key: secret } : { url: url.trim(), username, password: secret }
    setBusy(true)
    const { connect, signInAgain } = useServerStore.getState()
    const wrong = await (server ? signInAgain(server.id, form) : connect(form))
    setBusy(false)
    if (!wrong) return onDone()
    setProblem(wrong)
    ;(wrong.field === "url" && !server ? address : password).current?.focus()
  }

  const says = (id: string, text: string | null) => text && <p id={id} className="set-warn" role="alert">{text}</p>
  const ids = server ? `server-${server.id}` : "server-new"
  return (
    <form className="set-form set-signin" onSubmit={submit}>
      {!server && (
        <>
          <input
            ref={address} className="field" type="text" inputMode="url" autoComplete="off" spellCheck={false} autoFocus readOnly={busy}
            placeholder="Address, such as http://192.168.1.20:4533" aria-label="Address of the server" value={url}
            aria-invalid={!!under("url")} aria-describedby={under("url") || warning ? `${ids}-url` : undefined}
            onChange={(e) => setUrl(e.target.value)}
          />
          {says(`${ids}-url`, under("url") ?? (warning
            ? `This address is outside your home network and starts with http://, so your ${byKey ? "API key" : "password"} travels unprotected.`
            : null))}
        </>
      )}
      {!byKey && (
        <input
          className="field" type="text" autoComplete="off" spellCheck={false} readOnly={busy} autoFocus={!!server}
          placeholder="User name" aria-label="User name" value={username} onChange={(e) => setUsername(e.target.value)}
        />
      )}
      <input
        ref={password} className="field" type="password" autoComplete="off" readOnly={busy} autoFocus={!!server && byKey}
        placeholder={secretName} aria-label={secretName} value={secret}
        aria-invalid={!!under("secret")} aria-describedby={under("secret") ? `${ids}-secret` : undefined}
        onChange={(e) => setSecret(e.target.value)}
      />
      {says(`${ids}-secret`, under("secret"))}
      <div className="set-signin-actions">
        <button className="btn-go btn-sm" disabled={!ready}>{busy ? "Signing in…" : warning ? "Connect anyway" : server ? "Sign in" : "Connect"}</button>
        <button type="button" className="btn-quiet btn-sm" onClick={() => { setByKey(!byKey); setSecret(""); setProblem(null) }}>
          {byKey ? "Use a password instead" : "Use an API key instead"}
        </button>
      </div>
    </form>
  )
}

export function ConnectServerRow() {
  const [open, setOpen] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  return (
    <div className="set-row" data-setting="server-add">
      <div className="set-text">
        <p className="set-name">Connect a server</p>
        <div className="set-line">Navidrome, gonic, Airsonic and others. Its songs join your library.</div>
      </div>
      <div className="set-side">
        <button ref={button} type="button" className="btn-sec btn-sm" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? "Cancel" : "Connect"}
        </button>
      </div>
      {open && <div className="set-below"><SignInForm onDone={() => { setOpen(false); button.current?.focus() }} /></div>}
    </div>
  )
}

export function ServerRow({ server }: { server: Server }) {
  const done = useServerStore((s) => s.reading[server.id])
  const [signing, setSigning] = useState(false)
  const [asked, setAsked] = useState<Footprint | null>(null)
  const { id, name, base_url, last_error, last_sync_at, sign_in_again } = server
  const reading = done !== undefined
  const busy = reading || server.syncing
  const { lookNow, stop, footprint, remove } = useServerStore.getState()

  const failed = (e: unknown) => void toast.error(e instanceof Error ? e.message : `${name} could not be removed`)
  const ask = () => footprint(id).then(setAsked, failed)

  return (
    <div className="set-row" data-setting={`server-${id}`}>
      <div className="set-text">
        <p className="set-name">{name}</p>
        <div className="set-line">
          {busy ? (
            <span role="status">{done ? `Reading: ${counted(done, "song")} so far` : "Reading its songs…"}</span>
          ) : (
            <>
              {KINDS[server.kind] ?? server.kind} · {counted(server.song_count, "song")}, {last_sync_at ? `read ${ago(last_sync_at)}` : "not read to the end yet"}.{" "}
              {sign_in_again ? <span className="set-warn">The sign-in no longer works.</span>
                : last_error === STOPPED ? "Reading was stopped."
                : last_error && <span className="set-warn">{last_error}.</span>}
              <span className="set-path">{base_url}</span>
            </>
          )}
        </div>
      </div>
      <div className="set-side">
        {reading ? <button type="button" className="btn-sec btn-sm" onClick={() => stop(id)}>Stop</button>
          : sign_in_again ? (
            <button type="button" className="btn-go btn-sm" aria-expanded={signing} onClick={() => setSigning(!signing)}>
              {signing ? "Cancel" : "Sign in again"}
            </button>
          ) : <button type="button" className="btn-sec btn-sm" disabled={busy} onClick={() => void lookNow(id)}>Look now</button>}
        <button type="button" className="btn-quiet btn-icon" aria-label={`Remove ${name}`} title="Remove" disabled={busy} onClick={ask}>
          <X className="h-[18px] w-[18px]" strokeWidth={1.75} />
        </button>
      </div>
      {reading ? <div className="set-below"><div className="set-progress" data-unknown><i /></div></div>
        : signing && sign_in_again && <div className="set-below"><SignInForm server={server} onDone={() => setSigning(false)} /></div>}
      {asked && (
        <AlertDialog open onOpenChange={(open) => !open && setAsked(null)}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle className="sec-title">Remove {name}?</AlertDialogTitle>
              <AlertDialogDescription>{removalText(asked)}</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <AlertDialogAction variant="destructive" onClick={() => { setAsked(null); void remove(id).catch(failed) }}>Remove</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </div>
  )
}
