import { describe, expect, it } from "vitest"
import { ago, commonRoot, folderFacts, slashed, within } from "../folderFacts"

const folder = { id: 1, folder_path: "/music/rock", is_active: true, created_at: "2026-12-22 10:00:00", last_scan_at: null, song_count: 1, exists: true }
const now = Date.parse("2026-12-22T13:00:00Z")

describe("what a watched folder says about itself", () => {
  it("gives its songs and, right after the first import, when it was added", () => {
    expect(folderFacts(folder, now)).toEqual({ gone: false, songs: 1, looked: "3 hours ago" })
  })

  it("takes the last look once there is one", () => {
    expect(folderFacts({ ...folder, last_scan_at: "2026-12-22 12:58:00" }, now).looked).toBe("2 minutes ago")
  })

  it("is gone only when the server says so", () => {
    expect(folderFacts({ ...folder, exists: false }, now).gone).toBe(true)
  })

  it("claims nothing about songs or being gone with an older server", () => {
    const old = { ...folder, exists: undefined, song_count: undefined }
    expect(folderFacts(old, now)).toEqual({ gone: false, songs: undefined, looked: "3 hours ago" })
  })

  it("reads the server's times as UTC, with and without a zone", () => {
    expect(ago("2026-12-22 12:00:00", now)).toBe("1 hour ago")
    expect(ago("2026-12-22T12:00:00.000Z", now)).toBe("1 hour ago")
  })
})

it("writes Windows paths and shares with forward slashes, and leaves others alone", () => {
  expect(slashed("C:\\Users\\me\\Music")).toBe("C:/Users/me/Music")
  expect(slashed("D:\\")).toBe("D:/")
  expect(slashed("\\\\server\\share\\Music")).toBe("//server/share/Music")
  expect(slashed("/m/AC\\DC")).toBe("/m/AC\\DC")
})

describe("the folder offered under Keep looking", () => {
  const under = (...paths: string[]) => paths.reduceRight<{ name: string; path: string; song_count: number; subfolders?: never[] }[]>(
    (subfolders, path) => [{ name: path.split("/").pop()!, path, song_count: 3, subfolders: subfolders as never[] }], [])

  it("is one the disk knows, on Windows too", () => {
    expect(commonRoot(under("/C:", "/C:/Users", "/C:/Users/Music"))).toBe("C:/Users/Music")
    expect(commonRoot(under("/D:"))).toBe("D:/")
    expect(commonRoot(under("/home", "/home/music"))).toBe("/home/music")
  })

  it("is not offered when it is watched already", () => {
    expect(within("C:/Users/Music", "c:\\Users\\Music")).toBe(true)
    expect(within("D:/Music/Rock", "D:\\")).toBe(true)
    expect(within("/music/rock", "/music")).toBe(true)
    expect(within("/music2", "/music")).toBe(false)
    expect(within("/Music", "/music")).toBe(false)
  })
})
