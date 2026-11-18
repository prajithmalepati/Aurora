import { describe, it, expect } from "vitest"
import { isNewerVersion } from "@/lib/updater"

describe("isNewerVersion", () => {
  it("offers strictly newer versions", () => {
    expect(isNewerVersion("1.2.4", "1.2.3")).toBe(true)
    expect(isNewerVersion("v1.10.0", "1.9.9")).toBe(true)
    expect(isNewerVersion("2.0.0", "1.99.99")).toBe(true)
  })
  it("does not offer equal or older versions", () => {
    expect(isNewerVersion("1.2.3", "1.2.3")).toBe(false)
    expect(isNewerVersion("1.2.2", "1.2.3")).toBe(false)
    expect(isNewerVersion("1.9.9", "1.10.0")).toBe(false)
    expect(isNewerVersion("0.9.0", "1.0.0")).toBe(false)
  })
  it("orders prereleases per semver", () => {
    expect(isNewerVersion("1.0.0", "1.0.0-rc.1")).toBe(true)
    expect(isNewerVersion("1.0.0-rc.1", "1.0.0")).toBe(false)
    expect(isNewerVersion("1.0.0-rc.2", "1.0.0-rc.1")).toBe(true)
    expect(isNewerVersion("1.0.0-rc.10", "1.0.0-rc.9")).toBe(true)
    expect(isNewerVersion("1.0.0-beta", "1.0.0-alpha")).toBe(true)
    expect(isNewerVersion("1.0.0-alpha", "1.0.0-alpha.1")).toBe(false)
  })
  it("ignores build metadata and rejects garbage", () => {
    expect(isNewerVersion("1.0.0+b2", "1.0.0+b1")).toBe(false)
    expect(isNewerVersion("nightly", "1.0.0")).toBe(false)
    expect(isNewerVersion("1.0.0", "")).toBe(false)
  })
})
