/* One group's menu: include, leave out, and how many songs each would give. */
import { Ban, Check, Search } from "lucide-react"
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { fold, type FacetValue, type GroupId, type LibraryIndex } from "@/mix/index"
import { GROUPS, setJoin, setPick, type MixState, type PickMode } from "@/mix/model"
import { stage } from "@/night/appStage"
import { squircle } from "@/night/shape"
import { ROW, rowsInView, scrollTo } from "./rows"

/** more values than this get a find box and, where there is room, two columns */
const MANY = 14
const LIST_HEIGHT = 372

interface FilterMenuProps {
  group: GroupId
  anchor: HTMLElement
  index: LibraryIndex
  state: MixState
  counts: Int32Array
  onChange: (next: (state: MixState) => MixState) => void
  onClose: (focusButton: boolean) => void
}

/** Under its button, inside the window, and above the player bar. */
function place(panel: HTMLElement, anchor: HTMLElement) {
  const button = anchor.getBoundingClientRect()
  const width = panel.offsetWidth
  const x = Math.max(16, Math.min(button.x - 8, window.innerWidth - width - 16))
  const dock = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--night-dock")) || 102
  panel.style.left = `${x}px`
  panel.style.top = `${button.bottom + 10}px`
  panel.style.maxHeight = `${Math.max(240, window.innerHeight - button.bottom - 10 - Math.min(dock, 110))}px`
  panel.style.transformOrigin = `${button.x + button.width / 2 - x}px 0`
  panel.style.clipPath = squircle(width, panel.offsetHeight, 24)
}

/** The panel is glass while it is open, and closes when anything else is pressed. */
function usePanel(panel: React.RefObject<HTMLDivElement | null>, anchor: HTMLElement, close: () => void) {
  useLayoutEffect(() => {
    const element = panel.current!
    const measure = () => stage.measure()
    element.addEventListener("animationend", measure)
    stage.setGlass("panel", element, { r: 22, frost: 4.6 })
    stage.setPanel(true)
    return () => {
      element.removeEventListener("animationend", measure)
      stage.setPanel(false)
      stage.setGlass("panel", null)
    }
  }, [panel])
  useEffect(() => {
    const outside = (event: PointerEvent) => {
      const target = event.target as Element
      if (!panel.current?.contains(target) && !target.closest("[data-filter]")) close()
    }
    document.addEventListener("pointerdown", outside)
    window.addEventListener("resize", close)
    return () => {
      document.removeEventListener("pointerdown", outside)
      window.removeEventListener("resize", close)
    }
  }, [panel, close])
  // its height changes with what the find box leaves
  useLayoutEffect(() => place(panel.current!, anchor))
}

function Value({ value, mode, count, at, onPick }: {
  value: FacetValue
  mode: PickMode | 0
  count: number
  at: number
  onPick: (mode: PickMode | 0) => void
}) {
  const look = mode === 1 ? "in" : mode === -1 ? "out" : count ? "" : "zero"
  return (
    <li className={look}>
      <button className="mix-value" data-at={at} aria-pressed={mode === 1} onClick={() => onPick(mode === 1 ? 0 : 1)}>
        <i>
          <Check size={14} strokeWidth={3} />
        </i>
        <span>{value.label}</span>
        <b>{count}</b>
      </button>
      <button
        className="mix-not"
        aria-pressed={mode === -1}
        title={`Leave out ${value.label}`}
        aria-label={`Leave out ${value.label}`}
        onClick={() => onPick(mode === -1 ? 0 : -1)}
      >
        <Ban size={17} strokeWidth={1.8} />
      </button>
    </li>
  )
}

export function FilterMenu({ group, anchor, index, state, counts, onChange, onClose }: FilterMenuProps) {
  const { label, multi } = GROUPS.find((g) => g.id === group)!
  const values = index.facets[group].values
  const many = values.length > MANY
  const columns = many && window.innerWidth >= 720 ? 2 : 1
  const [find, setFind] = useState("")
  const [view, setView] = useState({ scroll: 0, height: LIST_HEIGHT })
  const panel = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const wanted = useRef<number | null>(null)
  usePanel(panel, anchor, useCallback(() => onClose(false), [onClose]))

  const folded = useMemo(() => values.map((v) => fold(v.label)), [values])
  const shown = useMemo(() => {
    const text = fold(find.trim())
    return values.flatMap((_, code) => (!text || folded[code].includes(text) ? [code] : []))
  }, [values, folded, find])

  const { rows, first, end } = rowsInView(shown.length, columns, view.scroll, view.height)
  const look = () => {
    const element = list.current!
    setView({ scroll: element.scrollTop, height: element.clientHeight || LIST_HEIGHT })
  }

  useEffect(() => {
    panel.current?.querySelector<HTMLElement>("input, button")?.focus({ preventScroll: true })
  }, [])
  // the row the arrows went to may only now be drawn
  useLayoutEffect(() => {
    if (wanted.current === null) return
    const row = panel.current?.querySelector<HTMLElement>(`[data-at="${wanted.current}"]`)
    if (row) {
      row.focus({ preventScroll: true })
      wanted.current = null
    }
  })

  const pick = (code: number, mode: PickMode | 0) => onChange((s) => setPick(s, values[code].key, mode))

  const go = (at: number) => {
    const element = list.current!
    element.scrollTop = scrollTo(at, columns, element.scrollTop, element.clientHeight)
    wanted.current = at
    look()
  }

  const onKeyDown = (event: React.KeyboardEvent) => {
    const target = event.target as HTMLElement
    if (event.key === "Escape") {
      event.preventDefault()
      event.stopPropagation()
      onClose(true)
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault()
      event.stopPropagation()
      const from = target.dataset.at === undefined ? -1 : Number(target.dataset.at)
      const to = Math.max(0, Math.min(shown.length - 1, from + (event.key === "ArrowDown" ? 1 : -1)))
      if (shown.length) go(to)
    } else if (event.key === "Enter" && target.tagName === "INPUT" && shown.length) {
      event.preventDefault()
      pick(shown[0], state.picks.get(values[shown[0]].key) === 1 ? 0 : 1)
    }
  }

  const chosen = values.some((v) => state.picks.has(v.key))
  return (
    <div
      ref={panel}
      className="mix-panel"
      data-wide={columns === 2 || undefined}
      role="dialog"
      aria-label={`Filter by ${label.toLowerCase()}`}
      onKeyDown={onKeyDown}
    >
      {many && (
        <label className="mix-find">
          <Search size={16} strokeWidth={1.8} />
          <input
            type="text"
            placeholder={`Find ${/^[AEIOU]/.test(label) ? "an" : "a"} ${label.toLowerCase()}`}
            aria-label={`Find in ${label}`}
            value={find}
            onChange={(e) => {
              setFind(e.target.value)
              list.current!.scrollTop = 0
              look()
            }}
          />
        </label>
      )}
      {multi && values.length > 0 && (
        <div className="mix-how">
          Songs with
          <div className="mix-seg" role="group" aria-label="How to combine">
            <button aria-pressed={!state.all.has(group)} onClick={() => onChange((s) => setJoin(s, group, false))}>
              any of these
            </button>
            <button aria-pressed={state.all.has(group)} onClick={() => onChange((s) => setJoin(s, group, true))}>
              all of these
            </button>
          </div>
        </div>
      )}
      <div ref={list} className="mix-values" onScroll={look}>
        {!shown.length && <p>{values.length ? "Nothing by that name." : `No ${label.toLowerCase()}s yet.`}</p>}
        <div style={{ height: rows * ROW }}>
          <ul style={{ transform: `translateY(${(first / columns) * ROW}px)`, gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>
            {shown.slice(first, end).map((code, i) => (
              <Value
                key={values[code].key}
                value={values[code]}
                mode={state.picks.get(values[code].key) ?? 0}
                count={counts[code]}
                at={first + i}
                onPick={(mode) => pick(code, mode)}
              />
            ))}
          </ul>
        </div>
      </div>
      <div className="mix-foot">
        <button
          className="mix-sec"
          disabled={!chosen}
          onClick={() => onChange((s) => values.reduce((next, v) => setPick(next, v.key, 0), s))}
        >
          Clear {label.toLowerCase()}
        </button>
        <button className="mix-go" onClick={() => onClose(true)}>
          Done
        </button>
      </div>
    </div>
  )
}
