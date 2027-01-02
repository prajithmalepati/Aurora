import { describe, expect, it } from "vitest"
import type { Song } from "@/types"
import { PAINTINGS } from "../paintings"
import { news, sleeves, START } from "../sleeves"

const song = (id: number, art: string) => ({ id, title: `Song ${id}`, album: `Album ${art}`, artist: "Someone", album_art_path: art, artwork_url: null }) as unknown as Song

describe("the carousel of the first start", () => {
  it("shows paintings before the import, each with its picture, beginning with the first", () => {
    const { length, cover } = sleeves([])
    expect(cover(START)).toBe(PAINTINGS[0])
    expect(new Set(Array.from({ length }, (_, i) => cover(i)))).toEqual(new Set(PAINTINGS))
    expect(PAINTINGS.filter((p) => !p.thumbUrl || !p.heroUrl)).toEqual([])
  })

  it("takes in the covers in the order they were found, each once, ahead of the painting in front", () => {
    const known = new Set<string>()
    // newest first, as the library answers
    const first = news([song(3, "b.jpg"), song(2, "a.jpg"), song(1, "a.jpg")], known)
    const second = news([song(4, "c.jpg"), song(3, "b.jpg")], known)
    expect([...first, ...second].map((f) => f.title)).toEqual(["Album a.jpg", "Album b.jpg", "Album c.jpg"])
    const all = [...first, ...second]
    const { cover } = sleeves(all, START + 6)
    expect([7, 8, 9].map((i) => cover(START + i))).toEqual(all.map((f) => f.cover))
    expect([6, 10].map((i) => cover(START + i))).toEqual([PAINTINGS[6], PAINTINGS[10]])
  })
})
