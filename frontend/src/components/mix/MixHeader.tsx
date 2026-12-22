/* The header: search, the mix said as a sentence, the ways to play it and the filters. */
import { Bookmark, ChevronDown, Code, Play, Search, Shuffle, X } from "lucide-react"
import { useCallback, type Ref } from "react"
import type { Arrange, GroupId, LibraryIndex } from "@/mix/index"
import { GROUPS, groupOf, sentence, setJoin, setPick, type Evaluation, type MixState, type Part } from "@/mix/model"
import { duration } from "@/mix/wall"
import { stage } from "@/night/appStage"

type Change = (next: (state: MixState) => MixState) => void

const ARRANGE: [Arrange, string][] = [
  ["colour", "Colour"],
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

/** The search box, drawn as glass by the stage. */
function useSearchGlass(): Ref<HTMLLabelElement> {
  return useCallback((element: HTMLLabelElement | null) => {
    stage.setGlass("top", element, { r: 20, frost: 3.6 })
    return () => stage.setGlass("top", null)
  }, [])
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
}

export function MixHeader(props: MixHeaderProps) {
  const { index, state, result, open, onChange } = props
  const glass = useSearchGlass()
  const any = state.picks.size > 0 || state.q.trim() !== ""
  const none = !result?.count
  const chosen = (group: GroupId) => [...state.picks.keys()].filter((key) => groupOf(key) === group).length
  return (
    <>
      <div className="mix-row mix-top">
        <label className="mix-search" ref={glass}>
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

      <div className="mix-row mix-mid">
        <div className="mix-say">
          <h1 aria-live="polite">
            Play{" "}
            {index &&
              sentence(index, state).map((part, i) => (
                <span key={i}>
                  <Word part={part} onChange={onChange} />{" "}
                </span>
              ))}
          </h1>
          {any && (
            <button className="mix-clear" onClick={props.onClear}>
              <X size={15} strokeWidth={1.8} />
              Clear all
            </button>
          )}
        </div>
        <div className="mix-acts">
          <button className="btn-go" disabled={none} onClick={props.onPlay}>
            <Play size={18} fill="currentColor" strokeWidth={0} />
            Play
          </button>
          <button className="btn-sec" disabled={none} onClick={props.onShuffle}>
            <Shuffle size={18} strokeWidth={1.8} />
            Shuffle
          </button>
          <button className="btn-sec" disabled={!any || !index} onClick={props.onSave}>
            <Bookmark size={18} strokeWidth={1.8} />
            Save mix
          </button>
        </div>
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
        <p className="mix-count">
          {result && (result.count ? `${result.count} ${result.count === 1 ? "song" : "songs"}` : "No songs")}
          {!!result?.count && <span className="mix-time">, {duration(result.duration)}</span>}
        </p>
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
      </div>
    </>
  )
}
