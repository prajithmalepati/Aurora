import { beforeEach, describe, expect, it, vi } from "vitest"
import { renderToStaticMarkup } from "react-dom/server"
import { run } from "@/components/menu/actions"
import { usePlayerStore } from "@/stores/playerStore"
import type { Song } from "@/types"
import type { Target } from "@/components/menu/types"
import { playList, pressPlay } from "../listPlay"
import { ListPlayButton } from "../ListPlayButton"

// the stores read what was kept as they are loaded
vi.hoisted(() => vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {} }))
vi.mock("@/components/menu/actions", () => ({ run: vi.fn() }))

const target = () => ({ kind: "playlist" }) as Target
const song = { id: 1, title: "paper boats" } as Song
const togglePlay = vi.fn()
const player = (queuePlaylistId: number | null, isPlaying: boolean) =>
  usePlayerStore.setState({ currentSong: song, queuePlaylistId, isPlaying, togglePlay })

describe("playing a list from the side bar", () => {
  beforeEach(() => vi.clearAllMocks())

  it("plays a list that does not play", () => {
    player(2, true)
    pressPlay(7, target)
    playList(7, target)
    expect(run).toHaveBeenCalledTimes(2)
    expect(run).toHaveBeenCalledWith("play", { kind: "playlist" })
    expect(togglePlay).not.toHaveBeenCalled()
  })
  it("pauses and goes on with the one that plays, and never starts it over", () => {
    player(7, true)
    pressPlay(7, target)
    expect(togglePlay).toHaveBeenCalledTimes(1)
    // a double click on the row leaves it playing
    playList(7, target)
    expect(togglePlay).toHaveBeenCalledTimes(1)
    player(7, false)
    playList(7, target)
    expect(togglePlay).toHaveBeenCalledTimes(2)
    expect(run).not.toHaveBeenCalled()
  })
  it("names itself after its list", () => {
    player(null, false)
    const html = renderToStaticMarkup(<ListPlayButton id={7} name="Evening walk" target={target} />)
    expect(html).toContain('aria-label="Play Evening walk"')
  })
})
