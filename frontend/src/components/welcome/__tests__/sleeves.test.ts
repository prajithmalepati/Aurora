import { describe, expect, it } from "vitest"
import { SLEEVE } from "@/night/shelf"
import type { Song } from "@/types"
import { news, sleeves } from "../sleeves"

const song = (id: number, art: string) => ({ id, title: `Song ${id}`, album: `Album ${art}`, artist: "Someone", album_art_path: art, artwork_url: null }) as unknown as Song

describe("the sleeves of the first start", () => {
  it("are all empty before the import", () => {
    const { length, cover } = sleeves([])
    expect(Array.from({ length }, (_, i) => cover(i))).toEqual(Array.from({ length }, () => SLEEVE))
  })

  it("fill in the order the covers were found, each cover once", () => {
    const known = new Set<string>()
    // newest first, as the library answers
    const first = news([song(3, "b.jpg"), song(2, "a.jpg"), song(1, "a.jpg")], known)
    const second = news([song(4, "c.jpg"), song(3, "b.jpg")], known)
    expect([...first, ...second].map((f) => f.title)).toEqual(["Album a.jpg", "Album b.jpg", "Album c.jpg"])
    const { length, cover } = sleeves([...first, ...second])
    const full = Array.from({ length }, (_, i) => cover(i)).flatMap((c, i) => (c === SLEEVE ? [] : [i]))
    expect(full).toHaveLength(3)
    expect(full[2] - full[0]).toBe(2)
    expect(full[0]).toBeGreaterThan(0)
    expect(full[2]).toBeLessThan(length - 1)
  })
})
