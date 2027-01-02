/* The head of every view: Play and Shuffle at its left edge, always at the same place, then title and count; on the right
   the search field, the list's own tools (see SongTable) and the view's actions. It stays when the page is scrolled. Above a list of songs their covers stand on the ground; the room and the head
   under it stay when the list is scrolled. */
import { useEffect, useRef, useState, type ReactNode } from "react"
import { Play, Search, Shuffle } from "lucide-react"
import { AlbumShelf, type AlbumsOf } from "@/components/shelf/AlbumShelf"
import { CoverShelf, type ShelfOf } from "@/components/shelf/CoverShelf"
import { FlatOver } from "@/components/shelf/FlatOver"
import { useShelfShown } from "@/components/shelf/useShelfShown"
import "@/components/shelf/shelf.css"
import { menuProps } from "@/components/menu/menuProps"
import { MoreButton } from "@/components/menu/MoreButton"
import type { Target } from "@/lib/menuTarget"
import { stage } from "@/night/appStage"
import { useStage } from "@/night/stage"
import { useMakeWay } from "./useMakeWay"

interface ViewHeaderProps {
  title: ReactNode
  count?: ReactNode
  /** Stands before everything else: the way back. */
  above?: ReactNode
  /** A picture before the title. */
  lead?: ReactNode
  onPlay?: () => void
  onShuffle?: () => void
  /** Screen reader names, where "Play" and "Shuffle" do not say enough. */
  playLabel?: string
  shuffleLabel?: string
  disabled?: boolean
  /** Play or Shuffle was pressed and the songs are still on their way. */
  busy?: boolean
  /** Stands right after the title. */
  after?: ReactNode
  /** The page's own tools, where no list below puts its own there. */
  tools?: ReactNode
  actions?: ReactNode
  /** What the page is about, for its menu. */
  menu?: () => Target
  search?: { value: string; onChange: (value: string) => void; placeholder: string; focus?: boolean }
  /** What stands above the list: the covers of its songs, or an album among others. */
  shelf?: ShelfOf | AlbumsOf
  /** The page's songs are not here yet: the ground it is going to have stays, and Play has its place. */
  pending?: boolean
  /** While they are pending, the covers' room stands empty above the list, so that nothing below it moves when they come. */
  roomy?: boolean
}

const SOME = [0]

type Shelf = ViewHeaderProps["shelf"]
const listOf = (shelf: Shelf): unknown[] | undefined => shelf && ("songs" in shelf ? shelf.songs : shelf.albums)

/** While a search finds nothing, the covers from before stay, so that the field does not move under who is typing. A
    page with a search gives the same array for as long as its list is the same. */
function useKeptShelf(shelf: Shelf, search: ViewHeaderProps["search"]): Shelf {
  const list = listOf(shelf)
  const [had, setHad] = useState<{ shelf: Shelf; none?: unknown[] }>({ shelf })
  if (!search || !list) return shelf
  if (list.length) {
    if (listOf(had.shelf) !== list) setHad({ shelf })
    return shelf
  }
  if (search.value && had.none !== list) setHad({ ...had, none: list })
  // the field was emptied, and the whole list is still on its way
  const searched = search.value || had.none === list
  return searched && listOf(had.shelf)?.length ? had.shelf : shelf
}

// one tree with and without the covers: the search field keeps its focus and its text when they go and come
export function ViewHeader({ shelf: given, pending, roomy, title, count, above, lead, after, ...controls }: ViewHeaderProps) {
  const shelf = useKeptShelf(given, controls.search)
  const covers = useShelfShown(listOf(shelf))
  const empty = useShelfShown(pending && roomy ? SOME : undefined) && !covers
  const shown = covers || empty
  const flat = useStage((s) => s.flat)
  // a page that turns out to have no covers says so: what a page before it left on the ground goes
  const bare = !!shelf && !shown && !pending
  useEffect(() => {
    if (bare) stage.expect("none")
  }, [bare])
  const head = useRef<HTMLElement>(null)
  useMakeWay(head, [shown, title, typeof count === "string" && count, pending, !!controls.onPlay, !!controls.onShuffle, !!controls.search, !!controls.actions])
  // Rows go under the head: the sky lies over them there (FlatOver). Without 3D graphics the head gets a ground of its own
  // while it stands over the page: a part of it is out of sight then
  useEffect(() => {
    const element = head.current!
    if (shown || typeof IntersectionObserver === "undefined") return
    const observer = new IntersectionObserver(([e]) => element.toggleAttribute("data-over", e.intersectionRatio < 1), {
      root: element.closest("[data-scroll-main]"),
      threshold: 1,
    })
    observer.observe(element)
    return () => {
      observer.disconnect()
      element.removeAttribute("data-over")
    }
  }, [shown])
  return (
    <>
      {empty && <div className="shelf-room" />}
      {covers && shelf && ("songs" in shelf ? <CoverShelf {...shelf} /> : <AlbumShelf {...shelf} />)}
      {!shown && !flat && <FlatOver />}
      <header ref={head} className={shown ? "shelf-head" : "shelf-head flat-head"}>
        {above}
        <PlayButtons pending={pending} {...controls} />
        <div className="shelf-name" {...(controls.menu && menuProps(controls.menu))}>
          {!shown && lead}
          <div className="shelf-title">
            <h1>{title}</h1>
            {count != null && <p>{count}</p>}
          </div>
        </div>
        {after}
        <Controls {...controls} />
      </header>
    </>
  )
}

type Parts = Omit<ViewHeaderProps, "title">

function PlayButtons({ onPlay, onShuffle, playLabel = "Play", shuffleLabel = "Shuffle", disabled, busy, pending, search }: Parts) {
  // the page of a phone that is only a search never has any
  if (search?.focus) return null
  // songs on their way, or a search that finds none: the title stays where it is
  if (!onPlay && !onShuffle && !pending && !search?.value) return null
  const button = (name: string, look: string, sign: ReactNode, press?: () => void) => (
    <button onClick={press} disabled={disabled || busy || !press} aria-busy={busy || undefined} aria-label={name} title={name} className={`${look} btn-round`}>
      {sign}
    </button>
  )
  return (
    <div className="shelf-play">
      {button(playLabel, "btn-go", <Play className="h-5 w-5 translate-x-px" fill="currentColor" aria-hidden="true" />, onPlay)}
      {button(shuffleLabel, "btn-quiet", <Shuffle className="h-[18px] w-[18px]" aria-hidden="true" />, onShuffle)}
    </div>
  )
}

function Controls({ tools, actions, menu, search }: Parts) {
  return (
    <div className="shelf-controls">
      {search && (
        <label className="field-box view-search">
          <Search className="h-4 w-4" aria-hidden="true" />
          <input
            type="search"
            autoFocus={search.focus}
            placeholder={search.placeholder}
            value={search.value}
            onChange={(e) => search.onChange(e.target.value)}
          />
        </label>
      )}
      <div data-head-tools className="head-tools">{tools}</div>
      {actions}
      {menu && <MoreButton target={menu} label="More" className="!h-9 !w-9 !opacity-100" />}
    </div>
  )
}
