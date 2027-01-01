import { describe, expect, it } from "vitest"
import { stepsFor } from "../installLine"

describe("how yt-dlp is installed", () => {
  it("has a line for each system", () => {
    expect(stepsFor("Win32").line).toMatch(/^winget install /)
    expect(stepsFor("MacIntel").line).toMatch(/^brew install /)
    // ~/.local/bin is one of the places the server looks in (yt_dlp.rs)
    expect(stepsFor("Linux x86_64").line).toContain("~/.local/bin/yt-dlp")
  })
})
