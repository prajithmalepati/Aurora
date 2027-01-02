import { describe, expect, it } from "vitest"
import { renderToStaticMarkup } from "react-dom/server"
import { PlaylistChoice } from "../PlaylistChoice"
import { playlistMode, scanRequest } from "@/lib/playlistMode"

describe("playlistMode", () => {
  it.each([
    [null, "none"],
    [0, "none"],
    [1, "none"],
    [2, "folders"],
    [50, "folders"],
    [51, "none"],
  ] as const)("with %s folders starts at %s", (folders, mode) => {
    expect(playlistMode(null, folders === null ? null : { folders, nested: 0 })).toBe(mode)
  })

  it("makes no playlists of albums that lie in their artists' folders", () => {
    expect(playlistMode(null, { folders: 39, nested: 38 })).toBe("none")
    expect(playlistMode(null, { folders: 10, nested: 5 })).toBe("folders")
  })

  it("keeps what was chosen", () => {
    expect(playlistMode("none", { folders: 5, nested: 0 })).toBe("none")
    expect(playlistMode("folders", { folders: 200, nested: 200 })).toBe("folders")
  })
})

describe("scanRequest", () => {
  const form = { folderPath: " /m ", playlistName: " Road " }
  it("names the one playlist", () => {
    expect(scanRequest(form, "one")).toEqual({ folder_path: "/m", playlist_name: "Road" })
  })
  it("sends no name otherwise", () => {
    expect(scanRequest(form, "none")).toEqual({ folder_path: "/m" })
    expect(scanRequest(form, "folders")).toEqual({ folder_path: "/m", folder_playlists: true })
  })
})

describe("PlaylistChoice", () => {
  const render = (mode: "none" | "one" | "folders", folders: number | null) =>
    renderToStaticMarkup(
      <PlaylistChoice mode={mode} folders={folders} name="" disabled={false} onMode={() => {}} onName={() => {}} />,
    )

  it("says how many folders hold songs", () => {
    expect(render("folders", 5)).toContain("5 folders hold songs")
    expect(render("folders", 1)).toContain("1 folder holds songs")
    expect(render("none", null)).not.toContain("hold")
  })

  it("asks for a name only for one playlist", () => {
    expect(render("one", 5)).toContain('aria-label="Playlist name"')
    expect(render("folders", 5)).not.toContain('aria-label="Playlist name"')
  })
})
