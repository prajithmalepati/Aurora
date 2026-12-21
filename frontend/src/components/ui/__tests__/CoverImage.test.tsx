import { describe, expect, it } from "vitest"
import { renderToStaticMarkup } from "react-dom/server"
import { CoverImage } from "../CoverImage"
import { coverStateFor, showsFallback } from "../coverImageState"

const html = (src: string | null | undefined) =>
  renderToStaticMarkup(<CoverImage src={src} alt="cover" className="c" fallback={<span>no cover</span>} />)

describe("CoverImage", () => {
  it("shows the image while it has not failed", () => {
    expect(html("/a.jpg")).toContain('<img src="/a.jpg" alt="cover" class="c"')
    expect(html("/a.jpg")).not.toContain("no cover")
  })

  it("shows the fallback when the source is missing", () => {
    for (const src of [null, undefined, ""]) expect(html(src)).toBe("<span>no cover</span>")
  })

  it("shows the fallback after an error", () => {
    expect(showsFallback({ src: "/a.jpg", failed: true })).toBe(true)
  })

  it("keeps a failure for the same source and resets it for a new one", () => {
    const failed = { src: "/a.jpg", failed: true }
    expect(coverStateFor(failed, "/a.jpg")).toBe(failed)
    const next = coverStateFor(failed, "/b.jpg")
    expect(next).toEqual({ src: "/b.jpg", failed: false })
    expect(showsFallback(next)).toBe(false)
    expect(coverStateFor(next, "/a.jpg")).toEqual({ src: "/a.jpg", failed: false })
  })
})
