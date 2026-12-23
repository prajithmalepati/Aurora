import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { renderToStaticMarkup } from "react-dom/server"
import { SkyLines } from "@/components/player/SkyLyrics"
import type { Lyrics } from "@/types/lyrics"
import { LyricsOffer } from "../LyricsOffer"
import { followTop, HOLD_MS, holder } from "../useFollow"

// the stores read what was kept as they are loaded
vi.hoisted(() => vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {} }))

const plain: Lyrics = { source: "embedded", synced: null, plain: "paper boats" }
const none: Lyrics = { source: null, synced: null, plain: null }
const timed: Lyrics = { source: "lrc_file", synced: [{ t_ms: 0, line: "paper boats" }, { t_ms: 4000, line: "go by" }], plain: null }

const offer = (lyrics: Lyrics | null, online: boolean, looking = false) =>
  renderToStaticMarkup(<LyricsOffer lyrics={lyrics} online={online} looking={looking} />).replaceAll("&#x27;", "'")

describe("under words that cannot follow the song", () => {
  it("offers the lookup and says what it sends", () => {
    const html = offer(plain, false)
    expect(html).toContain("These lyrics have no timing, so they can't follow the song.")
    expect(html).toContain("Find timed lyrics online</button>")
    expect(html).toContain("Sends the title, artist, album and duration to lrclib.net")
  })
  it("offers to find words where there are none", () => {
    const html = offer(none, false)
    expect(html).toContain("Find lyrics online</button>")
    expect(html).not.toContain("no timing")
  })
  it("with the lookup on says only that there is no timed version", () => {
    const html = offer(plain, true)
    expect(html).toContain("No timed version found.")
    expect(html).not.toContain("<button")
    expect(html).not.toContain("no timing")
  })
  it("does not say so before the answer is there, or when none came", () => {
    expect(offer(plain, true, true)).toContain("Looking for timed lyrics…")
    expect(offer(plain, true, true)).not.toContain("No timed version")
    expect(offer({ ...plain, failed: true }, true)).toContain("Couldn't reach lrclib.net.")
  })
  it("says nothing when the words have times", () => {
    expect(offer(timed, false)).toBe("")
    expect(offer(timed, true)).toBe("")
  })
})

describe("words with times", () => {
  it("mark the sung line and no other", () => {
    const html = renderToStaticMarkup(<SkyLines lines={timed.synced!} />)
    expect(html.match(/aria-current="true"/g)).toHaveLength(1)
    expect(html).toMatch(/aria-current="true"[^>]*>paper boats/)
  })
  it("stand with the sung line at its place", () => {
    expect(followTop({ offsetTop: 500, offsetHeight: 40 }, 600, 0.5)).toBe(220)
    expect(followTop({ offsetTop: 10, offsetHeight: 40 }, 600, 0.5)).toBe(0)
  })
})

describe("a scroll by hand", () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it("holds the following for 4 seconds from the last movement", () => {
    const then = vi.fn()
    const hand = holder(HOLD_MS, then)
    hand.hold()
    vi.advanceTimersByTime(3000)
    hand.hold()
    vi.advanceTimersByTime(3999)
    expect(hand.held()).toBe(true)
    expect(then).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(hand.held()).toBe(false)
    expect(then).toHaveBeenCalledOnce()
    expect(HOLD_MS).toBe(4000)
  })
  it("ends at once when a line is pressed", () => {
    const then = vi.fn()
    const hand = holder(HOLD_MS, then)
    hand.hold()
    hand.release()
    vi.advanceTimersByTime(HOLD_MS)
    expect(hand.held()).toBe(false)
    expect(then).not.toHaveBeenCalled()
  })
})
