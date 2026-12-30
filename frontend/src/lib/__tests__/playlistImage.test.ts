import { expect, it } from "vitest"
import { playlistPicture } from "../playlistImage"

it("gives a playlist's new picture another address, so that the old one is not shown from memory", () => {
  const list = { image_url: "/api/playlist-images/3.jpg", updated_at: "2026-12-30T10:00:00Z" }
  expect(playlistPicture(list)).not.toBe(playlistPicture({ ...list, updated_at: "2026-12-30T10:05:00Z" }))
  expect(playlistPicture({ ...list, image_url: null })).toBeNull()
})
