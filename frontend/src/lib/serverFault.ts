/* Why a song of the user's server did not come. */

/** A server that answers hands out one byte well within this; the sidecar itself waits much longer. */
const WAIT_MS = 5000

/** What to tell about the server's song at `url`; null when the server hands it out, so the fault is the song's. */
export async function serverFault(url: string, name: string, waitMs = WAIT_MS): Promise<string | null> {
  const unreachable = `Cannot reach "${name}"`
  const signal = AbortSignal.timeout(waitMs)
  // eslint-disable-next-line aurora/one-door -- asks for the very address the player could not play
  const res = await fetch(url, { headers: { Range: "bytes=0-0" }, signal }).catch(() => null)
  if (!res) return signal.aborted ? unreachable : null
  if (res.ok) {
    void res.body?.cancel()
    return null
  }
  const { code } = (await res.json().catch(() => ({}))) as { code?: string }
  if (code === "unreachable") return unreachable
  return code === "wrong_credentials" || res.status === 409 ? `Sign in to "${name}" again, in Settings` : null
}

/** What the sidecar says about a song at `url` of a source that comes with Aurora; null when it says nothing of use. */
export async function sourceFault(url: string): Promise<string | null> {
  // eslint-disable-next-line aurora/one-door -- asks for the very address the player could not play
  const res = await fetch(url, { headers: { Range: "bytes=0-0" }, signal: AbortSignal.timeout(WAIT_MS) }).catch(() => null)
  if (!res || res.ok) {
    void res?.body?.cancel()
    return null
  }
  const { detail } = (await res.json().catch(() => ({}))) as { detail?: string }
  return detail ?? null
}
