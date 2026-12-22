import { describe, expect, it } from "vitest"
import { renderToStaticMarkup } from "react-dom/server"
import { PlaylistChoice } from "../PlaylistChoice"
import { playlistMode, scanRequest } from "../playlistMode"

describe("playlistMode", () => {
  it.each([
    [null, "none"],
    [0, "none"],
    [1, "none"],
    [2, "folders"],
    [50, "folders"],
    [51, "none"],
  ] as const)("with %s folders starts at %s", (folders, mode) => {
    expect(playlistMode(null, folders)).toBe(mode)
  })

  it("keeps what was chosen", () => {
    expect(playlistMode("none", 5)).toBe("none")
    expect(playlistMode("folders", 200)).toBe("folders")
  })
})

describe("scanRequest", () => {
  const form = { folderPath: " /m ", playlistName: " Road ", importGenreTags: false }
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
