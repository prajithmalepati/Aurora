import { describe, expect, it } from "vitest"
import { renderToStaticMarkup } from "react-dom/server"
import { LicenceNotice } from "../LicenceNotice"
import { readLicences } from "../readLicences"

const answer = (body: string, ok = true) => async () => ({ ok, text: async () => body }) as Response

describe("LicenceNotice", () => {
  it("states the owner, the licence, no warranty, and where the source is", () => {
    const html = renderToStaticMarkup(<LicenceNotice />)
    expect(html).toContain(
      "Aurora © 2026 Prajith Malepati. Free software under the GNU GPL, version 3 or later. No warranty.",
    )
    expect(html).toContain('href="https://github.com/prajithmalepati/Aurora"')
    expect(html).toContain("Licenses of the parts Aurora uses")
  })
})

describe("readLicences", () => {
  it("gives the list the build wrote", async () => {
    await expect(readLicences(answer("Aurora © 2026\n\nreact"))).resolves.toBe("Aurora © 2026\n\nreact")
  })

  it("does not show the app page a server answers with for a missing file", async () => {
    await expect(readLicences(answer("<!doctype html>"))).rejects.toThrow()
    await expect(readLicences(answer("Aurora", false))).rejects.toThrow()
  })
})
