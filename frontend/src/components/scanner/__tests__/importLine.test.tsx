import { describe, expect, it } from "vitest"
import { renderToStaticMarkup } from "react-dom/server"
import { ImportLine } from "../ImportLine"

const render = (done: number, total: number) =>
  renderToStaticMarkup(<ImportLine done={done} total={total} onOpen={() => {}} onStop={() => {}} />)

describe("ImportLine", () => {
  it("says how far the import is and offers to stop it", () => {
    expect(render(120, 800)).toContain("Adding songs, 120 of 800")
    expect(render(120, 800)).toContain('aria-label="Stop adding songs"')
  })
  it("has no numbers before the files are counted", () => {
    expect(render(0, 0)).toContain("Adding songs")
    expect(render(0, 0)).not.toContain(" of ")
  })
})
