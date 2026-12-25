/* The head of every view: title and count on the left, Play, Shuffle and the view's own actions on the right,
   with the search field before them. Above a list of songs their covers stand on the ground; the room and the head
   under it stay when the list is scrolled. */
import { useEffect, useRef, type ReactNode } from "react"
import { Play, Search, Shuffle } from "lucide-react"
import { AlbumShelf, type AlbumsOf } from "@/components/shelf/AlbumShelf"
import { CoverShelf, type ShelfOf } from "@/components/shelf/CoverShelf"
import { useShelfShown } from "@/components/shelf/useShelfShown"
import "@/components/shelf/shelf.css"
import { menuProps } from "@/components/menu/menuProps"
import { MoreButton } from "@/components/menu/MoreButton"
import type { Target } from "@/components/menu/types"
import { stage } from "@/night/appStage"
import { useMakeWay } from "./useMakeWay"

interface ViewHeaderProps {
  title: ReactNode
  count?: ReactNode
  /** Stands above the title: the way back. */
  above?: ReactNode
  /** A picture before the title. */
  lead?: ReactNode
  onPlay?: () => void
  onShuffle?: () => void
  /** Screen reader names, where "Play" and "Shuffle" do not say enough. */
  playLabel?: string
  shuffleLabel?: string
  disabled?: boolean
  actions?: ReactNode
  /** What the page is about, for its menu. */
  menu?: () => Target
  search?: { value: string; onChange: (value: string) => void; placeholder: string }
  /** What stands above the list: the covers of its songs, or an album among others. */
  shelf?: ShelfOf | AlbumsOf
  /** The page's songs are not here yet: the ground it is going to have stays. */
  pending?: boolean
  /** While they are pending, the covers' room stands empty above the list, so that nothing below it moves when they come. */
  roomy?: boolean
}

const SOME = [0]

// one tree with and without the covers: the search field keeps its focus and its text when they go and come
export function ViewHeader({ shelf, pending, roomy, title, count, above, lead, ...controls }: ViewHeaderProps) {
  const covers = useShelfShown(shelf && ("songs" in shelf ? shelf.songs : shelf.albums))
  const empty = useShelfShown(pending && roomy ? SOME : undefined) && !covers
  const shown = covers || empty
  // a page that turns out to have no covers says so: what a page before it left on the ground goes
  const bare = !!shelf && !shown && !pending
  useEffect(() => {
    if (bare) stage.expect("none")
  }, [bare])
  const head = useRef<HTMLElement>(null)
  useMakeWay(head, [shown, title, !!controls.onPlay, !!controls.onShuffle, !!controls.search, !!controls.actions])
  return (
    <>
      {empty && <div className="shelf-room" />}
      {covers && shelf && ("songs" in shelf ? <CoverShelf {...shelf} /> : <AlbumShelf {...shelf} />)}
      <header ref={head} className={shown ? "shelf-head" : "sticky left-0 flex flex-wrap items-center gap-x-5 gap-y-2 px-4 pt-2 pb-4 md:px-8 md:pt-8"}>
        {above && (shown ? above : <div className="basis-full">{above}</div>)}
        <div className={shown ? "shelf-name" : `${lead ? "" : "head-name "}flex min-w-0 flex-1 basis-[220px] items-center gap-5`} {...(controls.menu && menuProps(controls.menu))}>
          {!shown && lead}
          <div className={shown ? "shelf-title" : "min-w-0"}>
            <h1 className={shown ? undefined : "view-title truncate text-[var(--text)]"}>{title}</h1>
            {count != null && <p className={shown ? undefined : "mt-0.5 text-[13px] tabular-nums text-[var(--text-2)]"}>{count}</p>}
          </div>
        </div>
        <Controls title={title} {...controls} className={shown ? "shelf-controls" : "head-controls flex flex-wrap items-center gap-2"} />
      </header>
    </>
  )
}

function Controls({ onPlay, onShuffle, playLabel, shuffleLabel, disabled, actions, menu, search, className }: ViewHeaderProps & { className: string }) {
  return (
    <div className={className}>
      {search && (
        <label className="field-box view-search">
          <Search className="h-4 w-4" aria-hidden="true" />
          <input
            type="search"
            placeholder={search.placeholder}
            value={search.value}
            onChange={(e) => search.onChange(e.target.value)}
          />
        </label>
      )}
      {onPlay && (
        <button onClick={onPlay} disabled={disabled} aria-label={playLabel} className="btn-go">
          <Play className="h-4 w-4" fill="currentColor" aria-hidden="true" />
          <span className="head-word">Play</span>
        </button>
      )}
      {onShuffle && (
        <button onClick={onShuffle} disabled={disabled} aria-label={shuffleLabel} className="btn-sec">
          <Shuffle className="h-4 w-4" aria-hidden="true" />
          <span className="head-word">Shuffle</span>
        </button>
      )}
      {actions}
      {menu && <MoreButton target={menu} label="More" className="!h-9 !w-9 !opacity-100" />}
    </div>
  )
}
