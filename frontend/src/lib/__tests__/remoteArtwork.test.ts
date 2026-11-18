import { describe, expect, it, vi } from "vitest"

vi.mock("@/lib/api", () => ({
  getBaseUrl: () => "http://127.0.0.1:8001",
  withToken: (u: string) => `${u}&token=t`,
}))

describe("remoteArtworkSrc", () => {
  it("routes http(s) artwork through the sidecar proxy", async () => {
    const { remoteArtworkSrc } = await import("@/lib/remoteArtwork")
    expect(remoteArtworkSrc("https://img.example/a b.jpg")).toBe(
      "http://127.0.0.1:8001/api/addons/artwork?url=https%3A%2F%2Fimg.example%2Fa%20b.jpg&token=t",
    )
  })
  it("ignores empty and non-http urls", async () => {
    const { remoteArtworkSrc } = await import("@/lib/remoteArtwork")
    expect(remoteArtworkSrc(null)).toBeUndefined()
    expect(remoteArtworkSrc("javascript:alert(1)")).toBeUndefined()
    expect(remoteArtworkSrc("data:image/png;base64,AA")).toBeUndefined()
  })
})
