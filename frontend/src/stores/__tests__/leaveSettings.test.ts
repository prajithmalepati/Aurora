import { expect, it } from "vitest"
import { openSettings } from "../settingsPageStore"
import { useSongStore } from "../songStore"

it("leads from Settings back to the page it was opened on, however it was opened", () => {
  const { setView, leaveSettings } = useSongStore.getState()
  setView({ kind: "albums" })
  setView({ kind: "settings" })
  // pressed again, or a link to one of its groups
  openSettings("look")
  leaveSettings()
  expect(useSongStore.getState().view).toEqual({ kind: "albums" })

  setView({ kind: "playlist", playlistId: 7 })
  openSettings("connections")
  leaveSettings()
  expect(useSongStore.getState().view).toEqual({ kind: "playlist", playlistId: 7 })
})
