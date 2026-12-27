/// <reference types="node" />
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { afterEach, describe, expect, it, vi } from "vitest"
import { filterCheckBin } from "./filterCheck"

describe("filterCheckBin", () => {
  const dir = mkdtempSync(join(tmpdir(), "filter-check-"))
  const name = process.platform === "win32" ? "filter_check.exe" : "filter_check"
  afterEach(() => vi.unstubAllEnvs())

  it("says once how to build a parser that is not there", () => {
    vi.stubEnv("CARGO_TARGET_DIR", join(dir, "empty"))
    expect(filterCheckBin).toThrow("cargo build -p aurora_core --bin filter_check")
  })

  it("looks where cargo was told to build", () => {
    mkdirSync(join(dir, "debug"))
    writeFileSync(join(dir, "debug", name), "")
    vi.stubEnv("CARGO_TARGET_DIR", dir)
    expect(filterCheckBin()).toBe(join(dir, "debug", name))
    rmSync(dir, { recursive: true })
  })
})
