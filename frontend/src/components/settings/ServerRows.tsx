import { useEffect, useRef, useState, type SubmitEvent } from "react"
import { flushSync } from "react-dom"
import { X } from "lucide-react"
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Dropdown } from "@/components/ui/Dropdown"
import { travelsUnprotected } from "@/lib/homeNetwork"
import { toast } from "@/lib/toast"
import { counted, lookEvery, NO_MUSIC, removalText, STOPPED, useServerStore, type Folder, type Footprint, type Problem, type SignIn } from "@/stores/serverStore"
import type { Server } from "@/types"
import { ago } from "./folderFacts"
import { Choice } from "./controls"
import { ADD_SERVER, ADD_STORAGE, addressFor, STORAGE, STORAGE_CHOICES, type StorageKind } from "./serverAdd"

const KINDS: Record<string, string> = { navidrome: "Navidrome", jellyfin: "Jellyfin", gonic: "gonic", airsonic: "Airsonic", subsonic: "Subsonic", webdav: "WebDAV" }
/** The sign-in, for a new server or again for `server`. What was typed stays until it has worked.
 *  New cloud storage is signed in to first, to choose a folder from what is there. */
function SignInForm({ server, storage = server?.kind === "webdav", onDone }: { server?: Server; storage?: boolean; onDone: () => void }) {
  const [url, setUrl] = useState(server?.base_url ?? "")
  const [username, setUsername] = useState(server?.username ?? "")
  const [secret, setSecret] = useState("")
  const [byKey, setByKey] = useState(!!server && !storage && server.username === "")
  const [folders, setFolders] = useState<Folder[] | null>(null)
  const [folder, setFolder] = useState("")
  const [kind, setKind] = useState<StorageKind>("other")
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

  const submit = async (e: SubmitEvent) => {
    e.preventDefault()
    if (!ready) return
    setProblem(null)
    if (!server && travelsUnprotected(url) && !warning) return setWarned(url)
    const form: SignIn = byKey ? { url: url.trim(), api_key: secret } : { url: url.trim(), username, password: secret }
    if (storage) form.kind = "webdav"
    setBusy(true)
    const { connect, signInAgain, testStorage } = useServerStore.getState()
    if (storage && !server && !folders) {
      const found = await testStorage(form)
      if ("folders" in found && found.folders.length > 0) {
        setBusy(false)
        return setFolders(found.folders)
      }
      if ("field" in found) {
        setBusy(false)
        return refused(found)
      }
    }
    if (folder) form.folder = folder
    const wrong = await (server ? signInAgain(server.id, form) : connect(form))
    setBusy(false)
    if (!wrong) return onDone()
    refused(wrong)
  }

  const refused = (wrong: Problem) => {
    setProblem(wrong)
    ;(wrong.field === "url" && !server ? address : password).current?.focus()
  }
  // another sign-in has other folders
  const typed = <T,>(set: (v: T) => void) => (v: T) => { set(v); setFolders(null); setFolder("") }

  const choose = (next: StorageKind) => {
    if (busy || next === kind) return
    typed(setUrl)(addressFor(next, url, kind))
    setKind(next)
    // one service's password is not for another
    setSecret("")
    setProblem(null)
    setWarned(null)
  }
  // where the service has one address, it is filled in and stands last
  const known = storage && !server && STORAGE[kind].url !== ""

  // not `autoFocus`: the field is drawn anew when it changes places, and the arrow keys would lose the choice
  useEffect(() => {
    if (!server) address.current?.focus()
  }, [server])

  const says = (id: string, text: string | null) => text && <p id={id} className="set-warn" role="alert">{text}</p>
  const ids = server ? `server-${server.id}` : storage ? "storage-new" : "server-new"
  const addressRows = !server && (
      <>
        <input
          ref={address} className="field" type="text" inputMode="url" autoComplete="off" spellCheck={false} readOnly={busy}
          placeholder={storage ? STORAGE[kind].placeholder : "Address, such as http://192.168.1.20:4533"}
          aria-label={storage ? "Address of the storage" : "Address of the server"} value={url}
          aria-invalid={!!under("url")} aria-describedby={under("url") || warning ? `${ids}-url` : undefined}
          onChange={(e) => typed(setUrl)(e.target.value)}
        />
        {says(`${ids}-url`, under("url") ?? (warning
          ? `This address is outside your home network and starts with http://, so your ${byKey ? "API key" : "password"} travels unprotected.`
          : null))}
      </>
  )
  return (
    <form className="set-form set-signin" onSubmit={submit}>
      {storage && !server && (
        <>
          <Choice name="storage-kind" label="Kind of storage" value={kind} options={STORAGE_CHOICES} onChange={choose} />
          <p className="set-line">{STORAGE[kind].line}</p>
        </>
      )}
      {!known && addressRows}
      {!byKey && (
        <input
          className="field" type="text" autoComplete="off" spellCheck={false} readOnly={busy} autoFocus={!!server}
          placeholder="User name" aria-label="User name" value={username} onChange={(e) => typed(setUsername)(e.target.value)}
        />
      )}
      <input
        ref={password} className="field" type="password" autoComplete="off" readOnly={busy} autoFocus={!!server && byKey}
        placeholder={secretName} aria-label={secretName} value={secret}
        aria-invalid={!!under("secret")} aria-describedby={under("secret") ? `${ids}-secret` : undefined}
        onChange={(e) => typed(setSecret)(e.target.value)}
      />
      {says(`${ids}-secret`, under("secret"))}
      {known && addressRows}
      {folders && (
        <>
          <label htmlFor={`${ids}-folder`}>Signed in. Which folder holds your music?</label>
          <Dropdown
            id={`${ids}-folder`} className="field" value={folder} autoFocus onChange={setFolder}
            options={[{ value: "", label: "All folders" }, ...folders.map((f) => ({ value: f.path, label: f.name }))]}
          />
        </>
      )}
      <div className="set-signin-actions">
        <button className="btn-go btn-sm" disabled={!ready}>{busy ? "Signing in…" : warning ? "Connect anyway" : server ? "Sign in" : folders ? "Add" : "Connect"}</button>
        {!storage && server?.kind !== "jellyfin" && (
          <button type="button" className="btn-quiet btn-sm" onClick={() => { setByKey(!byKey); setSecret(""); setProblem(null) }}>
            {byKey ? "Use a password instead" : "Use an API key instead"}
          </button>
        )}
      </div>
    </form>
  )
}

function AddRow({ add, storage }: { add: typeof ADD_SERVER; storage?: boolean }) {
  const [open, setOpen] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  return (
    <div className="set-row" data-setting={add.id}>
      <div className="set-text">
        <p className="set-name">{add.name}</p>
        <div className="set-line">{add.line}</div>
      </div>
      <div className="set-side">
        <button ref={button} type="button" className="btn-sec btn-sm" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? "Cancel" : "Connect"}
        </button>
      </div>
      {open && <div className="set-below"><SignInForm storage={!!storage} onDone={() => { setOpen(false); button.current?.focus() }} /></div>}
    </div>
  )
}

export const ConnectServerRow = () => <AddRow add={ADD_SERVER} />
export const ConnectStorageRow = () => <AddRow add={ADD_STORAGE} storage />

/** Where the same server answers when nobody does at the first address. */
function SecondAddress({ server: { id, name, username, second_url } }: { server: Server }) {
  const [open, setOpen] = useState(false)
  const [url, setUrl] = useState("")
  const [secret, setSecret] = useState("")
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const button = useRef<HTMLButtonElement>(null)
  const secretName = username ? "Password" : "API key"
  const ready = !busy && url.trim() !== "" && secret !== ""

  const show = () => {
    setUrl(second_url ?? "")
    setSecret("")
    setProblem(null)
    setOpen(true)
  }
  const close = () => {
    // the button has to be back before it can take the focus
    flushSync(() => setOpen(false))
    button.current?.focus()
  }
  const keep = async (form: SignIn) => {
    setProblem(null)
    setBusy(true)
    const wrong = await useServerStore.getState().setSecondAddress(id, form)
    setBusy(false)
    if (wrong) return setProblem(wrong.message)
    close()
  }
  const submit = (e: SubmitEvent) => {
    e.preventDefault()
    if (ready) void keep({ url: url.trim(), ...(username ? { password: secret } : { api_key: secret }) })
  }

  return (
    <div className="set-below">
      {!open && (
        <p className="set-line">
          <button ref={button} type="button" className="btn-quiet btn-sm -ml-[14px]" aria-label={`Second address of ${name}`} onClick={show}>
            {second_url ? "Change second address" : "Add a second address"}
          </button>
          {second_url && <span className="set-path">{second_url}</span>}
        </p>
      )}
      {open && (
        <form className="set-form set-signin mt-2" onSubmit={submit}>
          <p id={`second-${id}-line`} className="set-line">Second address, for a server you reach at home and away. Aurora uses it only when nobody answers at the first one.</p>
          <input
            className="field" type="text" inputMode="url" autoComplete="off" spellCheck={false} autoFocus readOnly={busy}
            placeholder="Such as https://music.example.com" aria-label="Second address" value={url}
            aria-invalid={!!problem} aria-describedby={problem ? `second-${id}-says` : `second-${id}-line`} onChange={(e) => { setUrl(e.target.value); setProblem(null) }}
          />
          <input
            className="field" type="password" autoComplete="off" readOnly={busy} placeholder={secretName} aria-label={secretName} value={secret}
            onChange={(e) => { setSecret(e.target.value); setProblem(null) }}
          />
          {problem && <p id={`second-${id}-says`} className="set-warn" role="alert">{problem}</p>}
          <div className="set-signin-actions">
            <button className="btn-go btn-sm" disabled={!ready}>{busy ? "Checking…" : "Save"}</button>
            <button type="button" className="btn-sec btn-sm" disabled={busy} onClick={close}>Cancel</button>
            {second_url && <button type="button" className="btn-quiet btn-sm" disabled={busy} onClick={() => void keep({ url: "" })}>Remove second address</button>}
          </div>
        </form>
      )}
    </div>
  )
}

const LOOKS = [["15", "Every 15 minutes"], ["60", "Every hour"], ["0", "Only when I ask"]] as const

export function ServerRow({ server }: { server: Server }) {
  const done = useServerStore((s) => s.reading[server.id])
  const tags = useServerStore((s) => s.tags[server.id])
  const [signing, setSigning] = useState(false)
  const [asked, setAsked] = useState<Footprint | null>(null)
  const { id, name, base_url, last_error, last_sync_at, sign_in_again } = server
  const reading = done !== undefined
  const busy = reading || server.syncing
  const held = server.held_back > 0 && !sign_in_again
  const { lookNow, setLookEvery, stop, footprint, remove } = useServerStore.getState()

  const failed = (e: unknown) => void toast.error(e instanceof Error ? e.message : `${name} could not be removed`)
  const ask = () => footprint(id).then(setAsked, failed)

  return (
    <div className="set-row" data-setting={`server-${id}`}>
      <div className="set-text">
        <p className="set-name">{name}</p>
        <div className="set-line">
          {busy ? (
            <span role="status">
              {tags ? `Reading tags: ${tags.read.toLocaleString()} of ${tags.of.toLocaleString()}` : done ? `Reading: ${counted(done, "song")} so far` : "Reading its songs…"}
            </span>
          ) : (
            <>
              {KINDS[server.kind] ?? server.kind} · {counted(server.present_count, "song")}, {server.song_count > server.present_count && `${(server.song_count - server.present_count).toLocaleString()} no longer there, `}{last_sync_at ? `read ${ago(last_sync_at)}` : "not read to the end yet"}.{" "}
              {server.kind === "webdav" && server.song_count === 0 && last_sync_at && !last_error && `${NO_MUSIC} `}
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
          ) : !held && <button type="button" className="btn-sec btn-sm" disabled={busy} onClick={() => void lookNow(id)}>Look now</button>}
        <button type="button" className="btn-quiet btn-icon" aria-label={`Remove ${name}`} title="Remove" disabled={busy} onClick={ask}>
          <X className="h-[18px] w-[18px]" strokeWidth={1.75} />
        </button>
      </div>
      {reading ? <div className="set-below"><div className="set-progress" data-unknown><i /></div></div>
        : signing && sign_in_again && <div className="set-below"><SignInForm server={server} onDone={() => setSigning(false)} /></div>}
      {!reading && held && (
        <div className="set-below">
          <p className="set-line">
            {server.held_back.toLocaleString()} of {counted(server.present_count, "song")} were not there at the last look. Aurora has kept them.
          </p>
          <div className="set-signin-actions mt-2">
            <button type="button" className="btn-sec btn-sm" disabled={busy} onClick={() => void lookNow(id)}>Look again</button>
            <button type="button" className="btn-quiet btn-sm" disabled={busy} onClick={() => void lookNow(id, { markGone: true })}>Mark as unavailable</button>
          </div>
        </div>
      )}
      {!reading && !sign_in_again && (
        <div className="set-below flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="set-line" aria-hidden="true">Looks for changes</span>
          <Choice
            name={`look-every-${id}`} label={`How often Aurora looks for changes on ${name}`} value={String(lookEvery(server)) as "0" | "15" | "60"}
            options={LOOKS} onChange={(minutes) => void setLookEvery(id, Number(minutes))}
          />
        </div>
      )}
      {!reading && !sign_in_again && server.kind !== "webdav" && <SecondAddress server={server} />}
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
