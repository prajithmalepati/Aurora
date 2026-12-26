/* The header: search, the mix said as a sentence, the ways to play it and the filters. */
import { useLayoutEffect, useRef, type ReactNode } from "react"
import { Bookmark, ChevronDown, Code, Play, Search, Shuffle, X } from "lucide-react"
import { prefersStill } from "@/lib/prefersStill"
import type { Arrange, GroupId, LibraryIndex } from "@/mix/index"
import { GROUPS, groupOf, sentence, setJoin, setPick, type Evaluation, type MixState, type Part } from "@/mix/model"
import { duration } from "@/mix/wall"

type Change = (next: (state: MixState) => MixState) => void

const ARRANGE: [Arrange, string][] = [
  ["colour", "Color"],
  ["year", "Year"],
  ["artist", "Artist"],
]

function Word({ part, onChange }: { part: Part; onChange: Change }) {
  if (part.kind === "text") return <>{part.text}</>
  if (part.kind === "join") {
    const other = part.word === "or" ? "and" : "or"
    if (!part.switchable) return <>{part.word}</>
    return (
      <button
        className="mix-join"
        title={`Switch to “${other}”`}
        onClick={() => onChange((s) => setJoin(s, part.group, other === "and"))}
      >
        {part.word}
      </button>
    )
  }
  const search = part.kind === "search"
  return (
    <button
      className="mix-token"
      aria-label={search ? "Clear search" : `Remove ${part.label}`}
      onClick={() => onChange((s) => (part.kind === "search" ? { ...s, q: "" } : setPick(s, part.key, 0)))}
    >
      <span>{part.kind === "search" ? `“${part.q}”` : part.label}</span>
      <X size={15} strokeWidth={2.4} />
    </button>
  )
}

const MAKES_ROOM: KeyframeAnimationOptions = { duration: 220, easing: "cubic-bezier(0.23, 1, 0.32, 1)" }

/** The sentence took or gave back a line: what stands below comes from where it was, by transform, so that the wall is
 *  laid out once. Its covers go to their new places by themselves. */
function makeRoom(h1: HTMLElement, by: number) {
  const say = h1.parentElement!
  const head = h1.closest(".mix-head")!
  const below = [head.querySelector<HTMLElement>(".mix-filters"), head.querySelector<HTMLElement>(".mix-acts")]
  for (const row of below) {
    // the buttons move only where they stand under the sentence
    if (row && row.offsetTop >= say.offsetTop + say.offsetHeight) {
      row.animate([{ transform: `translateY(${-by}px)` }, { transform: "none" }], MAKES_ROOM)
    }
  }
  if (by > 0) h1.animate([{ clipPath: `inset(0 0 ${by}px 0)` }, { clipPath: "inset(0)" }], MAKES_ROOM)
}

/** The sentence on one line, or on two where it does not fit. */
function Sentence({ children }: { children: ReactNode }) {
  const title = useRef<HTMLHeadingElement>(null)
  const words = useRef<HTMLSpanElement>(null)
  useLayoutEffect(() => {
    const [h1, text] = [title.current!, words.current!]
    if (typeof ResizeObserver === "undefined") return
    let was = 0
    const observer = new ResizeObserver(() => {
      const line = parseFloat(getComputedStyle(h1).lineHeight)
      h1.toggleAttribute("data-two", text.offsetHeight > line * 1.5)
      h1.toggleAttribute("data-over", text.offsetHeight > line * 2.5)
      const now = h1.offsetHeight
      // only a line more or less: a window drawn wider changes nothing by a few px
      if (was && Math.abs(now - was) > line / 2 && !prefersStill()) makeRoom(h1, now - was)
      was = now
    })
    observer.observe(text)
    return () => observer.disconnect()
  }, [])
  return (
    <h1 ref={title} aria-live="polite">
      <span ref={words}>{children}</span>
    </h1>
  )
}

interface MixHeaderProps {
  index: LibraryIndex | null
  state: MixState
  result: Evaluation | null
  /** the group whose menu is open */
  open: GroupId | null
  onChange: Change
  onClear: () => void
  onMenu: (group: GroupId, button: HTMLElement) => void
  onPlay: () => void
  onShuffle: () => void
  onSave: () => void
  onWrite: () => void
  /** a smart playlist is being chosen */
  making?: boolean
}

export function MixHeader(props: MixHeaderProps) {
  const { index, state, result, open, onChange } = props
  const any = state.picks.size > 0 || state.q.trim() !== ""
  const none = !result?.count
  const chosen = (group: GroupId) => [...state.picks.keys()].filter((key) => groupOf(key) === group).length
  return (
    <>
      <div className="mix-row mix-top">
        <label className="mix-search">
          <Search size={17} strokeWidth={1.8} />
          <input
            type="search"
            placeholder="Find a song, artist or album"
            aria-label="Search"
            value={state.q}
            onChange={(e) => onChange((s) => ({ ...s, q: e.target.value }))}
            onKeyDown={(e) => e.key === "Escape" && e.currentTarget.blur()}
          />
        </label>
        <button className="mix-write" onClick={props.onWrite}>
          <Code size={16} strokeWidth={1.8} />
          <span>Write a query</span>
        </button>
      </div>

      {props.making && <p className="mix-row mix-making">Choose what belongs in it, then press Save mix</p>}

      <div className="mix-row mix-mid">
        <div className="mix-say">
          <Sentence>
            Play{" "}
            {index &&
              sentence(index, state).map((part, i) => (
                <span key={i}>
                  <Word part={part} onChange={onChange} />{" "}
                </span>
              ))}
          </Sentence>
          {any && (
            <button className="mix-clear" aria-label="Clear all" title="Clear all" onClick={props.onClear}>
              <X size={15} strokeWidth={1.8} />
              <span>Clear all</span>
            </button>
          )}
        </div>
        {!none && (
        <div className="mix-acts">
          <button className="btn-go" onClick={props.onPlay}>
            <Play size={18} fill="currentColor" strokeWidth={0} />
            Play
          </button>
          <button className="btn-sec" onClick={props.onShuffle}>
            <Shuffle size={18} strokeWidth={1.8} />
            Shuffle
          </button>
          <button className="btn-sec" disabled={!any || !index} onClick={props.onSave}>
            <Bookmark size={18} strokeWidth={1.8} />
            Save mix
          </button>
        </div>
        )}
      </div>

      <div className="mix-row mix-filters">
        <span className="mix-by">Filter by</span>
        {GROUPS.map((group) => (
          <button
            key={group.id}
            className="mix-filter"
            data-filter={group.id}
            aria-haspopup="dialog"
            aria-expanded={open === group.id}
            onClick={(e) => props.onMenu(group.id, e.currentTarget)}
          >
            {group.label}
            {chosen(group.id) > 0 && <b>{chosen(group.id)}</b>}
            <ChevronDown size={15} strokeWidth={1.8} />
          </button>
        ))}
        {/* count and order go to the next line together */}
        <div className="mix-order">
        <p className="mix-count">
          {result && (result.count ? `${result.count} ${result.count === 1 ? "song" : "songs"}` : "No songs")}
          {!!result?.count && <span className="mix-time">, {duration(result.duration)}</span>}
        </p>
        {!none && (
        <div className="mix-sort">
          <span className="mix-by">Sort by</span>
          <div className="mix-seg" role="group" aria-label="Sort covers by">
            {ARRANGE.map(([arrange, label]) => (
              <button
                key={arrange}
                aria-pressed={state.arrange === arrange}
                onClick={() => onChange((s) => ({ ...s, arrange }))}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
        )}
        </div>
      </div>
    </>
  )
}
