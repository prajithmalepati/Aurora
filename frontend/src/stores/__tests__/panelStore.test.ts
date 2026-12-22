import { beforeEach, describe, expect, it } from "vitest"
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
})
