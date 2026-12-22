import { describe, expect, it } from "vitest"
import { musicFolderExample } from "../musicFolder"

describe("musicFolderExample", () => {
  it("shows a made-up user, in the system's own kind of path", () => {
    expect(musicFolderExample("Win32")).toBe("C:\\Users\\you\\Music")
    expect(musicFolderExample("Linux x86_64")).toBe("/home/you/Music")
    expect(musicFolderExample("MacIntel")).toBe("/Users/you/Music")
  })
})
