import { describe, expect, it, vi } from "vitest"
import { guestOf, isGuest, trackOf } from "../guestSongs"
import { streamUrl } from "../songSource"
import { isPlayable } from "@/stores/playerStore"

vi.hoisted(() => vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {} }))

const track = { id: "aB1", title: "First", artist: "A Maker", album: null, duration: 190, artworkURL: "https://node.example/c.jpg", format: "mp3" }

describe("a song that is not in the library", () => {
  it("has an id of its own below zero, the same every time", () => {
    const ids = ["aB1", "aB2", "Ab1"].map((id) => guestOf("x", { ...track, id }).id)
    expect(new Set([...ids, guestOf("y", track).id]).size).toBe(4)
    expect(ids.every((id) => Number.isSafeInteger(id) && isGuest({ id }))).toBe(true)
    expect(guestOf("x", { ...track, title: "Renamed" }).id).toBe(ids[0])
  })

  it("can be played, from the sidecar only", () => {
    const guest = guestOf("aurora.audius", { ...track, id: "a/b" })
    expect(isPlayable(guest)).toBe(true)
    expect(streamUrl(guest)).toMatch(/\/api\/addons\/aurora\.audius\/listen\/a%2Fb$/)
    // added, it plays as a song of the library; one of an add-on has to be asked for
    expect(streamUrl({ ...guest, id: 4 })).toMatch(/\/api\/songs\/4\/remote-stream$/)
    expect(streamUrl({ ...guest, id: 4, source: "addon:other" })).toBeNull()
  })

  it("goes back to its source as it came", () => {
    expect(trackOf(guestOf("x", track))).toEqual({ addonId: "x", track })
  })
})
