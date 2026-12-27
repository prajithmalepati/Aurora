import { describe, expect, it } from "vitest"
import { renderToStaticMarkup } from "react-dom/server"
import { ScrobbleRow } from "../ScrobbleRow"
import type { ScrobbleProviderStatus } from "@/types/scrobble"

const base: ScrobbleProviderStatus = {
  provider: "listenbrainz",
  available: true,
  connected: false,
  valid: false,
  user_name: null,
  address: null,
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
    expect(h).toContain("Sends title, artist, album and time of what plays, and keeps it once you have heard half of it or 4 minutes")
    expect(h).toContain("did not accept that token")
  })
  it("connected: user, pending, last success, Disconnect", () => {
    const h = html({ connected: true, valid: true, user_name: "alice", pending: 3, last_success_at: 1700000000 })
    expect(h).toContain("Connected as alice")
    expect(h).toContain("3 waiting to send")
    expect(h).toContain("Disconnect")
    expect(h).not.toContain('type="password"')
  })
  it("own server: an address may be given, and is shown once connected", () => {
    expect(html({}, "no")).toContain('aria-label="Server address"')
    expect(html({ connected: true, valid: true, user_name: "alice", address: "http://nas:8000/lb" })).toContain("Connected as alice at nas:8000.")
  })
  it("own server that rejected the login: its address stays in the form", () => {
    const h = html({ connected: true, valid: false, address: "http://nas:8000/lb" })
    expect(h).toContain('value="http://nas:8000/lb"')
    expect(h).toContain("nas:8000 rejected the saved login")
  })
  it("Last.fm has no address", () => {
    expect(html({ provider: "lastfm" }, "no")).not.toContain("Server address")
  })
  it("invalid: asks to reconnect", () => {
    const h = html({ connected: true, valid: false, pending: 2 })
    expect(h).toContain("Reconnect")
    expect(h).toContain("rejected the saved login")
  })
  it("invalid: Disconnect stands there too, also when it has failed", () => {
    expect(html({ connected: true, valid: false })).toContain(">Disconnect<")
    expect(html({ connected: true, valid: false }, "no")).toContain(">Disconnect<")
    expect(html({})).not.toContain("Disconnect")
  })
  it("connected: says why Disconnect did not work", () => {
    expect(html({ connected: true, valid: true, user_name: "alice" }, "The sign-in could not be erased")).toContain("The sign-in could not be erased")
  })
})
