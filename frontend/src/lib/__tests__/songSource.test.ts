import { describe, expect, it, vi } from "vitest"

vi.mock("@/lib/api", () => ({
  getBaseUrl: () => "http://127.0.0.1:8001",
  withToken: (u: string) => `${u}${u.includes("?") ? "&" : "?"}token=t`,
}))

const { coverAddress, coverSrc, sourceName, sourceOf, streamUrl } = await import("@/lib/songSource")

const addons = [{ id: "org.example", name: "Example", base_url: "", version: null, enabled: true, fail_count: 0, last_ok_at: null }]
const servers = [{ id: 3, kind: "navidrome", name: "Home", base_url: "", second_url: null, username: "", added_at: "", last_sync_at: null, last_error: null, song_count: 0, present_count: 0, look_every: null, held_back: 0, syncing: false, sign_in_again: false }]

describe("sourceOf", () => {
  it("tells a file, an add-on and a server apart", () => {
    expect(sourceOf("local_scan")).toEqual({ kind: "file" })
    expect(sourceOf("manual")).toEqual({ kind: "file" })
    expect(sourceOf(null)).toEqual({ kind: "file" })
    expect(sourceOf("addon:org.example")).toEqual({ kind: "addon", id: "org.example" })
    expect(sourceOf("server:12")).toEqual({ kind: "server", id: 12 })
  })

  it("takes nothing but a number for a server", () => {
    for (const odd of ["server:", "server:x", "server:1/2", "server:-1"]) expect(sourceOf(odd)).toEqual({ kind: "file" })
  })
})

describe("sourceName", () => {
  it("names add-ons and servers, and no file", () => {
    expect(sourceName("local_scan", addons, servers)).toBeNull()
    expect(sourceName("addon:org.example", addons, servers)).toBe("Example")
    expect(sourceName("addon:gone", addons, servers)).toBe("gone")
    expect(sourceName("server:3", addons, servers)).toBe("Home")
    expect(sourceName("server:9", addons, servers)).toBe("Music server")
  })
})

describe("covers", () => {
  const server = { source: "server:3", artwork_url: "/api/servers/3/cover/al%201" }

  it("of a server are the sidecar's own path, at the size asked for", () => {
    expect(coverAddress(server, 160)).toBe("http://127.0.0.1:8001/api/servers/3/cover/al%201?size=160")
    expect(coverSrc(server, 480)).toBe("http://127.0.0.1:8001/api/servers/3/cover/al%201?size=480&token=t")
  })

  it("of a server never send the token anywhere else", () => {
    for (const artwork_url of [null, "https://evil.example/a.png", "//evil.example/a", "/api/servers/3/cover/a/../../x", "/api/songs/1"]) {
      expect(coverSrc({ source: "server:3", artwork_url }, 160)).toBeUndefined()
    }
  })

  it("of an add-on go through the proxy under its name", () => {
    expect(coverAddress({ source: "addon:aurora.youtube", artwork_url: "https://img.example/a.png" }, 480)).toMatch(/&size=480$/)
    expect(coverAddress({ source: "addon:org.example", artwork_url: "https://img.example/a.png" }, 480)).not.toContain("size")
    expect(coverSrc({ source: "addon:org.example", artwork_url: "https://img.example/a.png" }, 160)).toBe(
      "http://127.0.0.1:8001/api/addons/artwork?url=https%3A%2F%2Fimg.example%2Fa.png&addon=org.example&token=t",
    )
  })
})

describe("streamUrl", () => {
  it("is the file route, the server's route, or none for an add-on", () => {
    expect(streamUrl({ id: 7, source: "local_scan" })).toBe("http://127.0.0.1:8001/api/songs/7/stream?token=t")
    expect(streamUrl({ id: 7, source: "server:3" })).toBe("http://127.0.0.1:8001/api/songs/7/remote-stream?token=t")
    expect(streamUrl({ id: 7, source: "addon:x" })).toBeNull()
  })
})

describe("Opus", () => {
  const paths = async (answer: string) => {
    vi.resetModules()
    vi.stubGlobal("Audio", class { canPlayType = (type: string) => (type === 'audio/webm; codecs="opus"' ? answer : "") })
    const { OPUS, soundPath } = await import("@/lib/songSource")
    vi.unstubAllGlobals()
    const youtube = { source: "addon:aurora.youtube", external_id: "a" }
    return [OPUS, soundPath({ id: -1, ...youtube }), soundPath({ id: 7, ...youtube }), soundPath({ id: 7, source: "server:3" }), soundPath({ id: 7 })]
  }

  it("is asked for where the window plays it, and only of a source that comes with Aurora", async () => {
    const others = ["/api/songs/7/remote-stream", "/api/songs/7/stream"]
    const plain = ["/api/addons/aurora.youtube/listen/a", "/api/songs/7/remote-stream"]
    expect(await paths("probably")).toEqual(["?opus=true", ...plain.map((path) => `${path}?opus=true`), ...others])
    expect(await paths("")).toEqual(["", ...plain, ...others])
  })
})

describe("an album of a server", () => {
  it("hands its cover on to the wall and the page", async () => {
    const { albumSong } = await import("@/components/albums/albumSong")
    const album = { album_name: "A", album_artist: "B", song_count: 1, total_duration: 1, cover_art_path: null, dominant_color: null, year: null, added: null }
    const served = albumSong({ ...album, source: "server:3", artwork_url: "/api/servers/3/cover/al" })
    expect(coverSrc(served, 160)).toBe("http://127.0.0.1:8001/api/servers/3/cover/al?size=160&token=t")
    expect(coverSrc(albumSong(album), 160)).toBeUndefined()
  })
})
