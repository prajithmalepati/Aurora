import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { renderToStaticMarkup } from "react-dom/server"
import { SkyLines } from "@/components/player/SkyLyrics"
import type { Lyrics } from "@/types/lyrics"
import { LyricsOffer } from "../LyricsOffer"
import { LONG_WAIT_MS, withWaits } from "@/lib/lyrics"
import { SyncedLyrics } from "../LyricsPanel"
import { lengthOf, nothingHere } from "../say"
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
    expect(html).toContain("Sends only the title, artist, album and length to lrclib.net")
  })
  it("offers to find words where there are none", () => {
    const html = offer(none, false)
    expect(html).toContain("Find lyrics online</button>")
    expect(html).not.toContain("no timing")
  })
  it("with the lookup on says only that there is no timed version", () => {
    const html = offer(plain, true)
    expect(html).toContain("Nobody has timed these lyrics yet")
    expect(html).not.toContain("<button")
    expect(html).not.toContain("no timing")
  })
  it("does not say so before the answer is there, or when none came", () => {
    expect(offer(plain, true, true)).toContain("Looking for timed lyrics…")
    expect(offer(plain, true, true)).not.toContain("Nobody has timed")
    expect(offer({ ...plain, failed: true }, true)).toContain("Couldn't reach lrclib.net.")
  })
  it("says nothing when the words have times", () => {
    expect(offer(timed, false)).toBe("")
    expect(offer(timed, true)).toBe("")
  })
})

describe("where no words are shown", () => {
  it("says why", () => {
    expect(nothingHere(none, null)).toBe("No lyrics found for this song.")
    expect(nothingHere({ ...none, source: "refused" }, null)).toBe("You said this song has no lyrics.")
    expect(nothingHere(none, { language: "hindi" })).toBe("Found lyrics in Hindi, but this song seems to be in another language.")
  })
  it("looks for no others once the listener has chosen", () => {
    expect(offer({ ...plain, source: "typed" }, true)).toBe("")
    expect(offer({ ...none, source: "refused" }, false)).toBe("")
  })
  it("tells words of another length from those of the song", () => {
    expect(lengthOf({ duration: 241 }, { duration: 240 })).toBe("4:01")
    expect(lengthOf({ duration: 351 }, { duration: 240 })).toBe("5:51, 1:51 longer")
    expect(lengthOf({ duration: 200 }, { duration: 240 })).toBe("3:20, 0:40 shorter")
    expect(lengthOf({ duration: null }, { duration: 240 })).toBe("")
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

describe("a line without words", () => {
  const lines = [{ t_ms: 0, line: "" }, { t_ms: 4000, line: "paper boats" }, { t_ms: 9000, line: " \u266a " }]
  for (const [where, html] of [
    ["the song page", () => renderToStaticMarkup(<SkyLines lines={lines} />)],
    ["the panel", () => renderToStaticMarkup(<SyncedLyrics lines={lines} seekTo={() => {}} />)],
  ] as const) {
    it(`is a note sign with a name on ${where}`, () => {
      expect(html().match(/<span class="sr-only">Music<\/span>/g)).toHaveLength(2)
      expect(html().match(/<svg[^>]*aria-hidden="true"/g)).toHaveLength(2)
      expect(html()).toContain("paper boats</button>")
    })
  }
  it("stands for a long wait before the first words", () => {
    const late = [{ t_ms: LONG_WAIT_MS, line: "paper boats" }]
    expect(withWaits(late)).toEqual([{ t_ms: 0, line: "" }, ...late])
    const soon = [{ t_ms: LONG_WAIT_MS - 1, line: "paper boats" }]
    expect(withWaits(soon)).toBe(soon)
    const marked = [{ t_ms: 20_000, line: "" }, { t_ms: 25_000, line: "paper boats" }]
    expect(withWaits(marked)).toBe(marked)
    expect(withWaits([])).toEqual([])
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
