import { useState } from "react"
import { useProxyStore } from "@/stores/proxyStore"

/** The way out. A name and password that are kept are not shown again: they are typed anew with a change. */
export function ProxyForm({ onDone }: { onDone: () => void }) {
  const { address, signs_in } = useProxyStore()
  const [typed, setTyped] = useState(address ?? "")
  const [username, setUsername] = useState("")
  const [password, setPassword] = useState("")
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)

  const submit = async (e: React.SubmitEvent) => {
    e.preventDefault()
    if (busy || !typed.trim()) return
    setBusy(true)
    setProblem(null)
    try {
      await useProxyStore.getState().save({ address: typed.trim(), username, password })
      onDone()
    } catch (e) {
      setProblem(e instanceof Error ? e.message : "The proxy could not be saved")
      setBusy(false)
    }
  }

  return (
    <form className="set-form" onSubmit={submit}>
      <input
        className="field" type="text" inputMode="url" autoComplete="off" spellCheck={false} autoFocus placeholder="Such as socks5://127.0.0.1:9050"
        aria-label="Address of the proxy" value={typed} onChange={(e) => setTyped(e.target.value)} disabled={busy}
      />
      <input
        className="field" type="text" autoComplete="off" spellCheck={false} placeholder="User name, if it needs one" aria-label="User name"
        value={username} onChange={(e) => setUsername(e.target.value)} disabled={busy}
      />
      <input
        className="field" type="password" autoComplete="off" placeholder="Password, if it needs one" aria-label="Password"
        value={password} onChange={(e) => setPassword(e.target.value)} disabled={busy}
      />
      <button className="btn-go btn-sm" disabled={busy || !typed.trim()}>{busy ? "Trying…" : "Save"}</button>
      <button type="button" className="btn-sec btn-sm" disabled={busy} onClick={onDone}>Cancel</button>
      {signs_in && <p className="set-line basis-full">Type the user name and password again. The saved ones are never shown.</p>}
      {problem && <p className="set-warn" role="alert">{problem}</p>}
    </form>
  )
}
