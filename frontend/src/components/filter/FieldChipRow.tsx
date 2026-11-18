import { useEffect, useRef, type KeyboardEvent } from "react"
import { useFilterStore } from "@/stores/filterStore"
import { parseFieldTerms } from "@/lib/chipState"
import { buildQueryTerm, labelForTerm, type FieldSpec } from "@/lib/fieldChips"
import { chipClassName } from "./chipClass"
import { FieldChipPicker } from "./FieldChipPicker"

interface Props {
  query: string
  knownAtoms: string[]
}

/**
 * Field chips (played:>5, genre:jazz) plus the `+ Filter` control. Chips are
 * tag-chip look-alikes: click cycles include -> exclude -> remove, and each chip
 * keeps its slot in the row while it cycles.
 */
export function FieldChipRow({ query, knownAtoms }: Props) {
  const addFieldTerm = useFilterStore((s) => s.addFieldTerm)
  const cycleFieldTerm = useFilterStore((s) => s.cycleFieldTerm)
  const removeFieldTerm = useFilterStore((s) => s.removeFieldTerm)
  const { terms, isCustom } = parseFieldTerms(query, knownAtoms)

  const chipRefs = useRef<Array<HTMLButtonElement | null>>([])
  const addRef = useRef<HTMLButtonElement>(null)
  // When a chip disappears, hand focus to a neighbour so keyboard users keep their place.
  const refocus = useRef<number | null>(null)
  useEffect(() => {
    if (refocus.current === null) return
    const idx = refocus.current
    refocus.current = null
    const target = chipRefs.current[Math.min(idx, terms.length - 1)] ?? addRef.current
    target?.focus()
  }, [terms.length])

  const onApply = (spec: FieldSpec) => {
    const term = buildQueryTerm({ spec, negated: false })
    if (term !== null) addFieldTerm(term)
  }

  const onChipKey = (e: KeyboardEvent, term: string, index: number) => {
    if (e.key === " ") {
      // Space cycles the chip, like Enter; keep it away from the global play/pause shortcut.
      e.preventDefault()
      e.nativeEvent.stopPropagation()
      cycleChip(term, index)
      return
    }
    if (e.key === "Backspace" || e.key === "Delete") {
      e.preventDefault()
      refocus.current = index
      removeFieldTerm(term)
    }
  }

  const cycleChip = (term: string, index: number) => {
    if (/^NOT\s/i.test(term)) refocus.current = index
    cycleFieldTerm(term)
  }

  return (
    <div
      role="group"
      aria-label="Field filters"
      className="flex flex-wrap items-center gap-1.5 border-t border-[rgba(255,255,255,0.05)] px-3 py-2"
    >
      {!isCustom &&
        terms.map((term, i) => {
          const excluded = /^NOT\s/i.test(term)
          const readable = labelForTerm(term)
          const label = readable ?? term
          return (
            <button
              key={i}
              ref={(el) => { chipRefs.current[i] = el }}
              type="button"
              onClick={() => cycleChip(term, i)}
              onKeyDown={(e) => onChipKey(e, term, i)}
              title={readable === null ? "This filter can't be read. Edit the query text, or press Delete to remove it" : "Click: include · again: exclude · again: remove"}
              aria-label={`${label}, ${excluded ? "excluded" : "included"}. Press Enter to change, Delete to remove`}
              className={`aurora-chip flex-shrink-0 whitespace-nowrap text-[11px] font-medium px-2.5 py-[2px] rounded-full transition-[color,background-color,border-color,box-shadow] duration-150 motion-reduce:transition-none ${
                readable === null
                  ? "text-[var(--aurora-danger)] border-[var(--aurora-danger)]/40 bg-transparent"
                  : chipClassName(excluded ? "excluded" : "included")
              }`}
            >
              {label}
            </button>
          )
        })}
      <FieldChipPicker ref={addRef} onApply={onApply} />
      {isCustom && (
        <span className="text-[10px] font-medium text-[var(--aurora-text-tertiary)] italic">
          Hand-edited query: filters you add are appended to the text
        </span>
      )}
    </div>
  )
}
