import { useState, type SubmitEvent } from "react"
import { useAddonStore, type AddonKey, type HomeQuestion } from "@/stores/addonStore"
import type { Addon } from "@/types"

function KeyFields({ name, value, onChange, busy }: AddonKey & { onChange: (key: AddonKey) => void; busy: boolean }) {
  return (
    <>
      <input
        className="field" type="text" autoComplete="off" spellCheck={false} disabled={busy}
        placeholder="Name, such as X-Api-Key" aria-label="Name of the key" value={name} onChange={(e) => onChange({ name: e.target.value, value })}
      />
      <input
        className="field" type="password" autoComplete="off" disabled={busy}
        placeholder="Value" aria-label="Value of the key" value={value} onChange={(e) => onChange({ name, value: e.target.value })}
      />
    </>
  )
}

const NONE: AddonKey = { name: "", value: "" }
const typed = (key: AddonKey) => key.name.trim() !== "" && key.value.trim() !== ""

/** What the user gives one add-on to send along. What is kept is never shown again, only that there is one. */
export function AddonKeyForm({ addon }: { addon: Addon }) {
  const [open, setOpen] = useState(false)
  const [key, setKey] = useState(NONE)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const save = async (next: AddonKey | null) => {
    setBusy(true)
    const wrong = await useAddonStore.getState().setKey(addon.id, next)
    setBusy(false)
    setProblem(wrong)
    if (wrong) return
    setKey(NONE)
    setOpen(false)
  }
  const submit = (e: SubmitEvent) => {
    e.preventDefault()
    if (typed(key) && !busy) void save(key)
  }
  if (!open) {
    return (
      <div className="set-form">
        <button type="button" className="btn-quiet btn-sm" onClick={() => setOpen(true)}>{addon.has_key ? "Change the key for this add-on" : "Key for this add-on"}</button>
        {addon.has_key && <button type="button" className="btn-quiet btn-sm" disabled={busy} onClick={() => void save(null)}>Remove the key</button>}
        {problem && <p className="set-warn" role="alert">{problem}</p>}
      </div>
    )
  }
  return (
    <form className="set-form" aria-label="Key for this add-on" onSubmit={submit}>
      <KeyFields {...key} onChange={setKey} busy={busy} />
      <button className="btn-sec btn-sm" disabled={busy || !typed(key)}>Save</button>
      <button type="button" className="btn-quiet btn-sm" onClick={() => { setOpen(false); setKey(NONE); setProblem(null) }}>Cancel</button>
      {problem && <p className="set-warn" role="alert">{problem}</p>}
    </form>
  )
}

/** The yes an add-on on the home network needs. */
export function HomeAsk({ address, busy, onYes, onNo }: { address: string; busy: boolean; onYes: () => void; onNo: () => void }) {
  return (
    <div className="set-form" role="group" aria-label="An add-on on your home network">
      <p className="set-line basis-full" role="status">
        This add-on is at {address}, on your home network. Aurora will reach nothing else there for it.
      </p>
      <button type="button" className="btn-go btn-sm" disabled={busy} onClick={onYes}>{busy ? "Adding…" : "Yes, add it"}</button>
      <button type="button" className="btn-quiet btn-sm" disabled={busy} onClick={onNo}>Cancel</button>
    </div>
  )
}

export function AddonAdd() {
  const [url, setUrl] = useState("")
  const [key, setKey] = useState<AddonKey | null>(null)
  const [question, setQuestion] = useState<HomeQuestion | null>(null)
  const [busy, setBusy] = useState(false)
  const add = async (address: string, atHome: boolean) => {
    setBusy(true)
    try {
      const asked = await useAddonStore.getState().addAddon(address, { atHome, key: key && typed(key) ? key : undefined })
      setQuestion(asked)
      if (!asked) {
        setUrl("")
        setKey(null)
      }
    } catch {
      setQuestion(null) // the store says what went wrong
    }
    setBusy(false)
  }
  if (question) {
    return <HomeAsk address={question.address} busy={busy} onYes={() => void add(question.base_url, true)} onNo={() => setQuestion(null)} />
  }
  return (
    <form className="set-form" onSubmit={(e) => { e.preventDefault(); if (url.trim()) void add(url.trim(), false) }}>
      <input
        className="field" type="text" name="url" inputMode="url" placeholder="Address of the add-on" aria-label="Address of the add-on"
        value={url} onChange={(e) => setUrl(e.target.value)} disabled={busy}
      />
      {key && <KeyFields {...key} onChange={setKey} busy={busy} />}
      <button className="btn-sec btn-sm" disabled={busy}>{busy ? "Adding…" : "Add"}</button>
      {!key && <button type="button" className="btn-quiet btn-sm" onClick={() => setKey(NONE)}>It needs a key</button>}
    </form>
  )
}
