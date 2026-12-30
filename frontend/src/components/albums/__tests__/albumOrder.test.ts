import { describe, expect, it } from "vitest"
import type { AlbumInfo } from "@/types"
import { findAlbums, inOrder, type AlbumOrder } from "../albumOrder"

const album = (album_name: string, album_artist: string, year: number | null, added: string) =>
  ({ album_name, album_artist, year, added }) as AlbumInfo
// by name, as they come
const albums = [
  album("Années", "Zoe", null, "2025-03"),
  album("Ballades", "ann", 1999, "2025-01"),
  album("Carmen", "Zoe", 2010, "2025-02"),
  album("Danses", "Bea", null, "2025-04"),
  album("Etudes", "Ann", 1999, "2025-01"),
]
const names = (list: AlbumInfo[]) => list.map((a) => a.album_name[0]).join("")

describe("the order of the albums", () => {
  it.each<[AlbumOrder, string]>([["album", "ABCDE"], ["artist", "BEDAC"], ["newest", "DACBE"], ["year", "CBEAD"]])("%s", (order, seen) => {
    expect(names(inOrder(albums, order))).toBe(seen)
  })
})

describe("the search among albums", () => {
  it("looks in names and artists, without accents and capitals, for every word", () => {
    expect(names(findAlbums(albums, "ANNEE"))).toBe("A")
    expect(names(findAlbums(albums, "zoe c"))).toBe("C")
    expect(findAlbums(albums, "q")).toEqual([])
    expect(findAlbums(albums, " ")).toBe(albums)
  })
})
