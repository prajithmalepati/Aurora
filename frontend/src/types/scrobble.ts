/** One provider's connection state, as returned by GET /api/scrobble/status. Never carries a credential. */
export interface ScrobbleProviderStatus {
  provider: "listenbrainz" | "lastfm"
  /** false when the build has no credentials for this provider (Last.fm). */
  available: boolean
  connected: boolean
  /** false after the provider rejected the saved credential: the user must reconnect. */
  valid: boolean
  user_name: string | null
  /** The user's own ListenBrainz server; null is ListenBrainz itself. */
  address: string | null
  /** Unix seconds. */
  last_success_at: number | null
  pending: number
}
