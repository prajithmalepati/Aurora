import { describe, expect, it, vi } from "vitest"
import { renderToStaticMarkup } from "react-dom/server"
import { Sidebar } from "../Sidebar"

// the stores read what was kept as they are loaded
vi.hoisted(() => vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {} }))

describe("the pages in the side bar", () => {
  it("stand in the order of use, Folders before Mix", () => {
    const html = renderToStaticMarkup(<Sidebar currentView={{ kind: "all-songs" }} onViewChange={() => {}} />)
    const nav = html.slice(html.indexOf("<nav"), html.indexOf("</nav>"))
    const names = [...nav.matchAll(/<span class="truncate">([^<]+)<\/span>/g)].map((m) => m[1])
    expect(names).toEqual(["All Songs", "Recently Added", "History", "Folders", "Mix", "Albums", "Discover"])
  })
})
