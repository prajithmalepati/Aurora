/* The head of every view: title and count on the left, Play, Shuffle and the view's own actions on the right,
   the search field below. */
import type { ReactNode } from "react"
import { Play, Search, Shuffle } from "lucide-react"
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
}

export function ViewHeader({ title, count, above, lead, onPlay, onShuffle, playLabel, shuffleLabel, disabled, actions, menu, search }: ViewHeaderProps) {
  return (
    <header className="sticky left-0 px-4 pt-2 pb-4 md:px-8 md:pt-8">
      {above}
      <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
        {lead}
        <div className="min-w-0 flex-1 basis-[220px]" {...(menu && menuProps(menu))}>
          <h1 className="view-title truncate text-[var(--text)]">{title}</h1>
          {count != null && <p className="mt-0.5 text-[13px] tabular-nums text-[var(--text-2)]">{count}</p>}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {onPlay && (
            <button onClick={onPlay} disabled={disabled} aria-label={playLabel} className="btn-go">
              <Play className="h-4 w-4" fill="currentColor" aria-hidden="true" />
              Play
            </button>
          )}
          {onShuffle && (
            <button onClick={onShuffle} disabled={disabled} aria-label={shuffleLabel} className="btn-sec">
              <Shuffle className="h-4 w-4" aria-hidden="true" />
              Shuffle
            </button>
          )}
          {actions}
          {menu && <MoreButton target={menu} label="More" className="!h-9 !w-9 !opacity-100" />}
        </div>
      </div>
      {search && (
        <div className="field-box mt-4">
          <Search className="h-4 w-4" aria-hidden="true" />
          <input
            type="text"
            placeholder={search.placeholder}
            value={search.value}
            onChange={(e) => search.onChange(e.target.value)}
          />
        </div>
      )}
    </header>
  )
}
