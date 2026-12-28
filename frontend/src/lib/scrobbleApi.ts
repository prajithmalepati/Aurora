import { api } from "@/lib/api"
import type { ScrobbleProviderStatus } from "@/types/scrobble"

const data = <T>(answer: Promise<{ data: T }>) => answer.then((a) => a.data)

export const scrobbleApi = {
  status: () => data(api.get<{ data: ScrobbleProviderStatus[] }>("/scrobble/status")),
  connectListenBrainz: (token: string, address: string | null) =>
    data(api.post<{ data: ScrobbleProviderStatus }>("/scrobble/listenbrainz/connect", { token, address })),
  connectLastFm: (username: string, password: string) =>
    data(api.post<{ data: ScrobbleProviderStatus }>("/scrobble/lastfm/connect", { username, password })),
  disconnect: (provider: string) => data(api.delete<{ data: ScrobbleProviderStatus }>(`/scrobble/${provider}`)),
}
