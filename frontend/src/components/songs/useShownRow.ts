/* The row "Show in list" asked for: brought to the middle of the view and marked for a moment. */
import { useEffect } from "react"
import type { Virtualizer } from "@tanstack/react-virtual"
import { middleOf } from "@/lib/listWindow"
import { toast } from "@/lib/toast"
import { clearReveal, isAt, useReveal } from "@/stores/revealStore"
import { useSongStore } from "@/stores/songStore"
import type { Song } from "@/types"

/** ms for a new page to be put where it was left (see PageSwap), and for a list that is not read yet. */
const SETTLES = 360
const NOT_THERE = 1500
const MARKED = 1200

/** The row is drawn a frame or so after the view has come to it. */
function mark(box: HTMLElement, songId: number, tries = 30): void {
  const row = box.querySelector(`[data-song-id="${songId}"]`)
  if (!row) return void (tries && requestAnimationFrame(() => mark(box, songId, tries - 1)))
  row.setAttribute("data-shown", "")
  setTimeout(() => row.removeAttribute("data-shown"), MARKED)
}

interface ShownRow {
  songs: Song[]
  /** the row a song stands in */
  rowOf: (index: number) => number
  loading: boolean
  /** the library's list, of which only a part is loaded and a search may hide songs */
  paged: boolean
  virtualizer: Virtualizer<HTMLElement, Element>
  scroller: HTMLElement | null
  anchor: HTMLElement | null
}

export function useShownRow({ songs, rowOf, loading, paged, virtualizer, scroller, anchor }: ShownRow): void {
  const reveal = useReveal((s) => s.reveal)
  const view = useSongStore((s) => s.view)
  const searched = useSongStore((s) => s.lastSearch)
  const hasMore = useSongStore((s) => s.hasMore)

  useEffect(() => {
    if (!reveal || !anchor || !scroller || loading || !isAt(view, reveal.place)) return
    if (paged && searched) return
    const index = songs.findIndex((s) => s.id === reveal.songId)
    if (index < 0 && paged && hasMore) {
      const { takeInNewSongs, totalCount } = useSongStore.getState()
      return void takeInNewSongs(totalCount)
    }
    const timer = setTimeout(() => {
      // a page on its way out has nothing to show
      if (anchor.closest("[inert]")) return
      clearReveal(reveal.n)
      if (index < 0) return void toast("That song is not in this list")
      const row = virtualizer.measurementsCache[rowOf(index)]
      if (!row) return
      const covered = parseFloat(getComputedStyle(scroller).scrollPaddingTop) || 0
      scroller.scrollTo({ top: middleOf(row, { height: scroller.clientHeight, covered }), behavior: "auto" })
      mark(scroller, reveal.songId)
    }, index < 0 ? NOT_THERE : SETTLES)
    return () => clearTimeout(timer)
  }, [reveal, view, searched, hasMore, songs, rowOf, loading, paged, virtualizer, scroller, anchor])
}
