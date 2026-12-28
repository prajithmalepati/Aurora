import { ApiError, askServer } from "@/lib/api"
import type { ScrobbleProviderStatus } from "@/types/scrobble"

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response
  try {
    res = await askServer(path, {
      method,
      headers: { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  } catch {
    throw new ApiError("Cannot reach server — check that the backend is running", 0)
  }
  const json = await res.json().catch(() => ({}))
  if (!res.ok) throw new ApiError(json.detail || res.statusText, res.status)
  return json.data as T
}

export const scrobbleApi = {
  status: () => call<ScrobbleProviderStatus[]>("GET", "/scrobble/status"),
  connectListenBrainz: (token: string, address: string | null) =>
    call<ScrobbleProviderStatus>("POST", "/scrobble/listenbrainz/connect", { token, address }),
  connectLastFm: (username: string, password: string) =>
    call<ScrobbleProviderStatus>("POST", "/scrobble/lastfm/connect", { username, password }),
  disconnect: (provider: string) => call<ScrobbleProviderStatus>("DELETE", `/scrobble/${provider}`),
}
