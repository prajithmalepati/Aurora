import { describe, expect, it } from "vitest"
import { changesLibrary, libraryChanged, libraryVersion, onLibraryChange } from "../stale"

describe("changesLibrary", () => {
  it("is true for writes to songs, tags, playlists and scans", () => {
    const writes: [string, string][] = [
      ["POST", "/songs"],
      ["DELETE", "/songs/4/tags/2"],
      ["DELETE", "/tags/3"],
      ["POST", "/playlists/1/songs"],
      ["POST", "/tags/import"],
      ["POST", "/watch/2/scan"],
      ["POST", "/addons/x/save"],
      ["POST", "/library/file"],
    ]
    expect(writes.filter(([method, path]) => !changesLibrary(method, path))).toEqual([])
  })

  it("is false for reads, also those sent as a POST", () => {
    const reads: [string, string][] = [
      ["GET", "/songs"],
      ["POST", "/songs/by-ids"],
      ["POST", "/songs/12/played"],
      ["POST", "/songs/goes-with"],
      ["POST", "/addons/x/heard"],
      ["POST", "/addons/x/ahead/abc"],
      ["POST", "/library/file?look=true"],
      ["POST", "/filter"],
      ["POST", "/tags/import?dry_run=1"],
      ["POST", "/playback/now-playing"],
    ]
    expect(reads.filter(([method, path]) => changesLibrary(method, path))).toEqual([])
  })
})

describe("libraryChanged", () => {
  it("raises the version and tells whoever listens, until they leave", () => {
    let heard = 0
    const off = onLibraryChange(() => heard++)
    const before = libraryVersion()
    libraryChanged()
    off()
    libraryChanged()
    expect([libraryVersion() - before, heard]).toEqual([2, 1])
  })
})
