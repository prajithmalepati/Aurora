import { describe, expect, it } from "vitest"
import { renderToStaticMarkup } from "react-dom/server"
import { ScrobbleRow } from "../ScrobblingSection"
import type { ScrobbleProviderStatus } from "@/types/scrobble"

const base: ScrobbleProviderStatus = {
  provider: "listenbrainz",
  available: true,
  connected: false,
  valid: false,
  user_name: null,
  last_success_at: null,
  pending: 0,
}
const html = (s: Partial<ScrobbleProviderStatus>, error: string | null = null) =>
  renderToStaticMarkup(
    <ScrobbleRow status={{ ...base, ...s }} busy={false} error={error} onConnect={() => {}} onDisconnect={() => {}} />,
  )

describe("ScrobbleRow", () => {
  it("not connected: password token input, Connect, plain copy, inline error", () => {
    const h = html({}, "ListenBrainz did not accept that token")
    expect(h).toContain('type="password"')
    expect(h).toMatch(/autocomplete="off"/i)
    expect(h).toContain("Connect")
    expect(h).toContain("Sends the title, artist, album and time of songs you finish listening to")
    expect(h).toContain("did not accept that token")
  })
  it("connected: user, pending, last success, Disconnect", () => {
    const h = html({ connected: true, valid: true, user_name: "alice", pending: 3, last_success_at: 1700000000 })
    expect(h).toContain("Connected as alice")
    expect(h).toContain("3 waiting to send")
    expect(h).toContain("Disconnect")
    expect(h).not.toContain('type="password"')
  })
  it("invalid: asks to reconnect", () => {
    const h = html({ connected: true, valid: false, pending: 2 })
    expect(h).toContain("Reconnect")
    expect(h).toContain("rejected the saved login")
  })
  it("Last.fm without build credentials", () => {
    expect(html({ provider: "lastfm", available: false })).toContain("Not available in this build")
  })
})
