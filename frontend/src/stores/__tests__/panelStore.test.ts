import { beforeEach, describe, expect, it } from "vitest"
import { useStage } from "@/night/stage"
import { usePanelStore } from "../panelStore"

describe("side panel", () => {
  beforeEach(() => usePanelStore.getState().close())

  it("opens and closes with the same button", () => {
    usePanelStore.getState().toggle("queue")
    expect(usePanelStore.getState().open).toBe("queue")
    usePanelStore.getState().toggle("queue")
    expect(usePanelStore.getState().open).toBeNull()
  })

  it("shows one panel at a time", () => {
    usePanelStore.getState().toggle("queue")
    usePanelStore.getState().toggle("lyrics")
    expect(usePanelStore.getState().open).toBe("lyrics")
  })

  const songPage = (lifted: boolean) => useStage.setState({ lifted })
  const press = (panel: "queue" | "lyrics") => usePanelStore.getState().toggle(panel)

  it("closes lyrics opened on the song page when the page is left", () => {
    songPage(true)
    press("lyrics")
    songPage(false)
    expect(usePanelStore.getState().open).toBeNull()
  })

  it("keeps lyrics opened on another page, also after a visit to the song page", () => {
    songPage(false)
    press("lyrics")
    songPage(true)
    songPage(false)
    expect(usePanelStore.getState().open).toBe("lyrics")
  })

  it("closes only lyrics that way, not the queue", () => {
    songPage(true)
    press("queue")
    songPage(false)
    expect(usePanelStore.getState().open).toBe("queue")
  })
})
