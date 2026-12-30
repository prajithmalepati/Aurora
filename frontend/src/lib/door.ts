/* What the doors for other programs share: a stream the window holds open while the setting is on. */
import { api, getAuroraToken, getBaseUrl } from "@/lib/api"
import { useSettingsStore } from "@/stores/settingsStore"

/** One stream, from its opening to its end. */
export async function readDoor(path: string, signal: AbortSignal, hear: (message: unknown) => void): Promise<void> {
  const token = getAuroraToken()
  const res = await fetch(`${getBaseUrl()}/api${path}`, {
    method: "POST",
    headers: token ? { "X-Aurora-Token": token } : {},
    signal,
  })
  if (!res.ok || !res.body) return
  const reader = res.body.getReader()
  signal.addEventListener("abort", () => void reader.cancel().catch(() => {}))
  const decoder = new TextDecoder()
  let rest = ""
  for (;;) {
    const { done, value } = await reader.read()
    if (done) return
    const lines = (rest + decoder.decode(value, { stream: true })).split("\n")
    rest = lines.pop() ?? ""
    for (const line of lines) if (line.startsWith("data: ")) hear(JSON.parse(line.slice(6)))
  }
}

const AGAIN = 2000

/** Holds a door open until the returned function is called. */
export function holdDoor(listen: (signal: AbortSignal) => Promise<void>, off: string, wanted: () => boolean = () => true): () => void {
  const ended = new AbortController()
  void (async () => {
    while (!ended.signal.aborted && wanted()) {
      // the server may be restarting: try again
      await listen(ended.signal).catch(() => {})
      if (!ended.signal.aborted) await new Promise((done) => setTimeout(done, AGAIN))
    }
  })()
  return () => {
    ended.abort()
    void api.post(off, {}).catch(() => {})
  }
}

/** Opens and closes with a setting, in every window of the app. */
export function followSetting(setting: "assistant" | "tools", kept: string, open: (wanted: () => boolean) => () => void): void {
  let close: (() => void) | undefined
  const follow = (on: boolean) => {
    if (on === !!close) return
    if (on) close = open(() => localStorage.getItem(kept) === "true")
    else {
      close?.()
      close = undefined
    }
  }
  follow(useSettingsStore.getState()[setting])
  useSettingsStore.subscribe((s) => follow(s[setting]))
  // switched in another window of the app
  window.addEventListener("storage", (e) => {
    if (e.key === kept) useSettingsStore.setState({ [setting]: e.newValue === "true" })
  })
}
