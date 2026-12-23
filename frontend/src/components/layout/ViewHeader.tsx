/* The head of every view: title and count on the left, Play, Shuffle and the view's own actions on the right,
   with the search field before them. Above a list of songs their covers stand on the ground; scrolled away, the head
   stays at the top as a slim line with one small cover. */
import { useEffect, useRef, useState, type ReactNode } from "react"
import { Play, Search, Shuffle } from "lucide-react"
import { AlbumShelf, type AlbumsOf } from "@/components/shelf/AlbumShelf"
import { CoverShelf, type ShelfOf } from "@/components/shelf/CoverShelf"
import { useShelfShown } from "@/components/shelf/useShelfShown"
import { AlbumArt } from "@/components/songs/AlbumArt"
import { albumSong } from "@/components/albums/albumSong"
import type { CoverSong } from "@/night/covers"
import "@/components/shelf/shelf.css"
import { menuProps } from "@/components/menu/menuProps"
import { MoreButton } from "@/components/menu/MoreButton"
import type { Target } from "@/components/menu/types"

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
}

// one tree with and without the covers: the search field keeps its focus and its text when they go and come
export function ViewHeader({ shelf, title, count, above, lead, ...controls }: ViewHeaderProps) {
  const shown = useShelfShown(shelf && ("songs" in shelf ? shelf.songs : shelf.albums))
  const head = useRef<HTMLElement>(null)
  const [front, setFront] = useState<CoverSong | null>(null)
  const small = !shelf ? null : "songs" in shelf ? front : albumSong(shelf.albums[shelf.at])

  // the head becomes slim over the last stretch before it reaches the top
  useEffect(() => {
    if (!shown) return
    const element = head.current!
    const scroller = element.closest<HTMLElement>("[data-scroll-main]")!
    const root = document.documentElement
    let was = ""
    const fold = () => {
      const from = element.parentElement!.querySelector<HTMLElement>(".shelf-room")!.offsetHeight
      const now = Math.max(0, Math.min(1, (scroller.scrollTop - from + 70) / 70))
      // in a low window it is slim from the start, but no row has passed under it yet
      const over = Math.min(now, scroller.scrollTop / 24)
      if (`${now} ${over}` === was) return
      was = `${now} ${over}`
      element.style.setProperty("--fold", now.toFixed(3))
      element.style.setProperty("--over", over.toFixed(3))
      root.toggleAttribute("data-folded", now === 1)
    }
    fold()
    root.setAttribute("data-shelf", "")
    scroller.addEventListener("scroll", fold, { passive: true })
    window.addEventListener("resize", fold)
    return () => {
      window.removeEventListener("resize", fold)
      scroller.removeEventListener("scroll", fold)
      root.removeAttribute("data-shelf")
      root.removeAttribute("data-folded")
    }
  }, [shown])

  return (
    <>
      {shown && shelf && ("songs" in shelf ? <CoverShelf {...shelf} onFront={setFront} /> : <AlbumShelf {...shelf} />)}
      <header ref={head} className={shown ? "shelf-head" : "sticky left-0 flex flex-wrap items-center gap-x-5 gap-y-2 px-4 pt-2 pb-4 md:px-8 md:pt-8"}>
        {above && (shown ? above : <div className="basis-full">{above}</div>)}
        <div className={shown ? "shelf-name" : "flex min-w-0 flex-1 basis-[220px] items-center gap-5"} {...(controls.menu && menuProps(controls.menu))}>
          {shown ? <span className="shelf-small">{small && <AlbumArt song={small} size="fill" />}</span> : lead}
          <div className={shown ? "shelf-title" : "min-w-0"}>
            <h1 className={shown ? undefined : "view-title truncate text-[var(--text)]"}>{title}</h1>
            {count != null && <p className={shown ? undefined : "mt-0.5 text-[13px] tabular-nums text-[var(--text-2)]"}>{count}</p>}
          </div>
        </div>
        <Controls title={title} {...controls} className={shown ? "shelf-controls" : "flex flex-wrap items-center gap-2"} />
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
