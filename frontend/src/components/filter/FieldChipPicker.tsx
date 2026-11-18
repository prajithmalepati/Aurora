import { forwardRef, useState, type KeyboardEvent, type ReactNode } from "react"
import { Command as CommandPrimitive } from "cmdk"
import { ChevronLeft, Minus, Plus } from "lucide-react"
import { Command, CommandInput, CommandItem, CommandList } from "@/components/ui/command"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import {
  FIELDS, fieldMeta, operatorsFor, buildTerm, minutesToSeconds, isTextRepresentable,
  type AgoUnit, type FieldId, type FieldMeta, type FieldOp, type FieldSpec,
} from "@/lib/fieldChips"
import { useFacetValues } from "./useFacetValues"

type Step =
  | { kind: "field" }
  | { kind: "op"; field: FieldId }
  | { kind: "value"; field: FieldId; op: FieldOp }

// Row look borrowed from AutocompleteDropdown: surface-hover fill + 3px accent bar on the active row.
const ROW =
  "relative rounded-none px-3 py-1.5 text-[12px] text-[var(--aurora-text-secondary)] " +
  "data-selected:bg-[var(--aurora-surface-hover)] data-selected:text-[var(--aurora-text)] " +
  "data-selected:before:absolute data-selected:before:left-0 data-selected:before:top-0 data-selected:before:bottom-0 " +
  "data-selected:before:w-[3px] data-selected:before:rounded-r data-selected:before:bg-[var(--aurora-accent-interactive)]"

// Fields and chips use the same quiet-button vocabulary as the Mix action buttons.
const FIELD_INPUT =
  "h-8 w-full rounded-md bg-white/[0.02] px-2.5 text-[12px] tabular-nums text-[var(--aurora-text)] " +
  "shadow-[inset_0_0_0_1px_var(--aurora-rim)] focus-visible:outline-none " +
  "focus-visible:shadow-[inset_0_0_0_1px_rgba(45,212,191,0.35)] placeholder:text-[var(--aurora-text-tertiary)]"
const NO_SPIN = "[appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
const QUIET_BTN =
  "h-8 px-3 rounded-full text-[12px] font-semibold inline-flex items-center justify-center gap-1.5 " +
  "text-[var(--aurora-text-secondary)] hover:text-[var(--aurora-text)] transition-colors duration-150 " +
  "motion-reduce:transition-none disabled:opacity-40 disabled:pointer-events-none aurora-focus"
const STEP_BTN =
  "h-8 w-8 flex-shrink-0 rounded-md inline-flex items-center justify-center text-[var(--aurora-text-secondary)] " +
  "hover:text-[var(--aurora-text)] transition-colors duration-150 motion-reduce:transition-none aurora-focus"
const QUIET_SURFACE = { background: "var(--aurora-surface)", boxShadow: "inset 0 0 0 1px var(--aurora-rim)" }

const PLURAL: Partial<Record<FieldId, string>> = {
  genre: "genres", artist: "artists", albumartist: "album artists", album: "albums", format: "formats",
}

const DEFAULT_NUMBER: Partial<Record<FieldId, number>> = {
  played: 5, duration: 5, bitrate: 320, samplerate: 44100, bitdepth: 16, year: 2000, track: 1, tagcount: 0,
}

const PRESETS: Array<{ label: string; n: number; unit: AgoUnit }> = [
  { label: "7 days", n: 7, unit: "d" },
  { label: "30 days", n: 30, unit: "d" },
  { label: "90 days", n: 90, unit: "d" },
  { label: "1 year", n: 1, unit: "y" },
]

/** Keeps arrow keys and Enter working in cmdk lists that have no visible search box. */
function ListFocus({ label }: { label: string }) {
  return <CommandPrimitive.Input autoFocus aria-label={label} className="sr-only" />
}

function Crumb({ children, onBack }: { children: ReactNode; onBack: () => void }) {
  return (
    <div className="flex items-center gap-1 px-2 pt-2 pb-1">
      <button type="button" onClick={onBack} aria-label="Back" className={`${STEP_BTN} !h-6 !w-6`}>
        <ChevronLeft className="h-3.5 w-3.5" />
      </button>
      <span className="label-micro text-[var(--aurora-text-secondary)] truncate">{children}</span>
    </div>
  )
}

function NumberField({
  value, onChange, label, suffix, autoFocus,
}: { value: string; onChange: (v: string) => void; label: string; suffix?: string; autoFocus?: boolean }) {
  const bump = (d: number) => {
    const n = Number(value)
    onChange(String(Math.max(0, (Number.isFinite(n) ? n : 0) + d)))
  }
  return (
    <div className="flex items-center gap-1">
      <button type="button" tabIndex={-1} aria-label={`Decrease ${label}`} onClick={() => bump(-1)} className={STEP_BTN}>
        <Minus className="h-3.5 w-3.5" />
      </button>
      <input
        type="number"
        inputMode="numeric"
        min={0}
        step={1}
        aria-label={label}
        autoFocus={autoFocus}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className={`${FIELD_INPUT} ${NO_SPIN} text-center min-w-0`}
      />
      <button type="button" tabIndex={-1} aria-label={`Increase ${label}`} onClick={() => bump(1)} className={STEP_BTN}>
        <Plus className="h-3.5 w-3.5" />
      </button>
      {suffix && <span className="text-[11px] text-[var(--aurora-text-tertiary)] w-9 flex-shrink-0">{suffix}</span>}
    </div>
  )
}

function NumberValue({ meta, op, onApply }: { meta: FieldMeta; op: FieldOp; onApply: (s: FieldSpec) => void }) {
  const start = String(DEFAULT_NUMBER[meta.id] ?? 1)
  const [a, setA] = useState(start)
  const [b, setB] = useState(meta.id === "year" ? "2009" : String(Number(start) + 10))
  const isDuration = meta.id === "duration"
  const conv = (v: string) => (isDuration ? minutesToSeconds(Number(v)) : Number(v))
  const between = op === "between"
  const spec: FieldSpec = between
    ? { field: meta.id, op: "between", a: conv(a), b: conv(b) }
    : { field: meta.id, op: op as "gt", n: conv(a) }
  const valid = a.trim() !== "" && (!between || b.trim() !== "") && buildTerm(spec) !== null
  return (
    <form
      className="flex flex-col gap-2 p-3"
      onSubmit={(e) => { e.preventDefault(); if (valid) onApply(spec) }}
    >
      <NumberField value={a} onChange={setA} label={between ? `${meta.label} from` : meta.label} suffix={meta.unit} autoFocus />
      {between && (
        <>
          <span className="text-[11px] text-[var(--aurora-text-tertiary)] text-center">and</span>
          <NumberField value={b} onChange={setB} label={`${meta.label} to`} suffix={meta.unit} />
        </>
      )}
      {between && !valid && a.trim() !== "" && b.trim() !== "" && (
        <p className="text-[11px] text-[var(--aurora-danger)]">The first number must not be larger than the second.</p>
      )}
      <button type="submit" disabled={!valid} className={`${QUIET_BTN} self-end`} style={QUIET_SURFACE}>
        Add filter
      </button>
    </form>
  )
}

function DateValue({ meta, op, onApply }: { meta: FieldMeta; op: "within" | "older"; onApply: (s: FieldSpec) => void }) {
  const [n, setN] = useState("14")
  const [unit, setUnit] = useState<AgoUnit>("d")
  const custom: FieldSpec = { field: meta.id, op, n: Number(n), unit }
  const valid = n.trim() !== "" && buildTerm(custom) !== null
  return (
    <>
      <Command className="!bg-transparent !p-0 !h-auto" label={`${meta.label} range`}>
        <ListFocus label={`${meta.label} range`} />
        <CommandList className="max-h-none py-1">
          {PRESETS.map((p) => (
            <CommandItem key={p.label} value={p.label} className={ROW} onSelect={() => onApply({ field: meta.id, op, n: p.n, unit: p.unit })}>
              {p.label}
            </CommandItem>
          ))}
        </CommandList>
      </Command>
      <form
        className="flex items-center gap-1.5 px-3 pb-3 pt-2 border-t border-[var(--aurora-rim)]"
        onSubmit={(e) => { e.preventDefault(); if (valid) onApply(custom) }}
      >
        <input
          type="number" min={1} step={1} aria-label="Custom amount" value={n}
          onChange={(e) => setN(e.target.value)} className={`${FIELD_INPUT} ${NO_SPIN} !w-16 flex-shrink-0 text-center`}
        />
        <select
          aria-label="Custom unit" value={unit} onChange={(e) => setUnit(e.target.value as AgoUnit)}
          className={`${FIELD_INPUT} flex-1 min-w-0`}
        >
          <option value="d">days</option>
          <option value="w">weeks</option>
          <option value="m">months</option>
          <option value="y">years</option>
        </select>
        <button type="submit" disabled={!valid} className={QUIET_BTN} style={QUIET_SURFACE}>Add</button>
      </form>
    </>
  )
}

function StringValue({ meta, onApply }: { meta: FieldMeta; onApply: (s: FieldSpec) => void }) {
  const [search, setSearch] = useState("")
  const facets = useFacetValues(meta.facet ? meta.id : null)
  const text = search.trim()
  const needle = text.toLowerCase()
  const matches = facets.values
    .filter((v) => needle === "" || String(v.value).toLowerCase().includes(needle))
    .slice(0, 50)
  const exact = matches.some((v) => String(v.value).toLowerCase() === needle)
  const showFreeText = text !== "" && !exact
  const apply = (value: string) => {
    if (isTextRepresentable(value)) onApply({ field: meta.id, op: "contains", text: value })
  }
  const noun = PLURAL[meta.id]
  return (
    <Command shouldFilter={false} className="!bg-transparent !p-0 !h-auto" label={`${meta.label} contains`}>
      <CommandInput
        autoFocus
        value={search}
        onValueChange={setSearch}
        placeholder={meta.facet ? `Search ${noun ?? "values"} or type your own` : `${meta.label} contains…`}
        aria-label={`${meta.label} contains`}
      />
      <CommandList className="py-1">
        {meta.facet && facets.status === "loading" && (
          <p className="px-3 py-3 text-[12px] text-[var(--aurora-text-tertiary)]">Loading {noun}…</p>
        )}
        {meta.facet && facets.status === "error" && (
          <p className="px-3 py-3 text-[12px] text-[var(--aurora-danger)]">Couldn't load {noun}. You can still type one.</p>
        )}
        {meta.facet && facets.status === "ready" && facets.values.length === 0 && (
          <p className="px-3 py-3 text-[12px] font-display-italic text-[var(--aurora-text-tertiary)]">
            No {noun} in your library yet
          </p>
        )}
        {meta.facet && facets.status === "ready" && facets.values.length > 0 && matches.length === 0 && !showFreeText && (
          <p className="px-3 py-3 text-[12px] text-[var(--aurora-text-tertiary)]">No matching {noun}</p>
        )}
        {matches.map((v) => (
          <CommandItem key={String(v.value)} value={`v:${String(v.value)}`} className={ROW} onSelect={() => apply(String(v.value))}>
            <span className="truncate">{String(v.value)}</span>
            <span className="ml-auto pl-2 text-[10px] tabular-nums text-[var(--aurora-text-tertiary)]">{v.count}</span>
          </CommandItem>
        ))}
        {showFreeText && (
          <CommandItem forceMount value={`free:${text}`} className={ROW} onSelect={() => apply(text)} disabled={!isTextRepresentable(text)}>
            <span className="truncate">Use “{text}”</span>
          </CommandItem>
        )}
        {text.includes('"') && (
          <p className="px-3 py-2 text-[11px] text-[var(--aurora-danger)]">Double quotes can't be used in a filter value.</p>
        )}
        {!meta.facet && text === "" && (
          <p className="px-3 py-3 text-[12px] text-[var(--aurora-text-tertiary)]">Type part of the {meta.label.toLowerCase()}</p>
        )}
      </CommandList>
    </Command>
  )
}

function PickerBody({ onApply, onClose }: { onApply: (spec: FieldSpec) => void; onClose: () => void }) {
  const [step, setStep] = useState<Step>({ kind: "field" })

  const back = () => {
    if (step.kind === "value") setStep({ kind: "op", field: step.field })
    else if (step.kind === "op") setStep({ kind: "field" })
    else onClose()
  }

  // Escape backs out one step; only the first step lets it close the picker.
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape" && step.kind !== "field") {
      e.preventDefault()
      e.stopPropagation()
      back()
    }
  }

  const finish = (spec: FieldSpec) => {
    onApply(spec)
    onClose()
  }

  let body: ReactNode
  if (step.kind === "field") {
    body = (
      <Command className="!bg-transparent !p-0 !h-auto" label="Filter by">
        <CommandInput autoFocus placeholder="Filter by…" aria-label="Filter by" />
        <CommandList className="max-h-[min(440px,55vh)] py-1">
          {FIELDS.map((f) => (
            <CommandItem key={f.id} value={f.label} className={ROW} onSelect={() => setStep({ kind: "op", field: f.id })}>
              {f.label}
            </CommandItem>
          ))}
        </CommandList>
      </Command>
    )
  } else if (step.kind === "op") {
    const meta = fieldMeta(step.field)
    body = (
      <>
        <Crumb onBack={back}>{meta.label}</Crumb>
        <Command className="!bg-transparent !p-0 !h-auto" label={`${meta.label} operator`}>
          <ListFocus label={`${meta.label} operator`} />
          <CommandList className="max-h-none py-1">
            {operatorsFor(step.field).map((o) => (
              <CommandItem
                key={o.id}
                value={o.label}
                className={ROW}
                onSelect={() => {
                  if (o.id === "never") finish({ field: step.field, op: "never" })
                  else setStep({ kind: "value", field: step.field, op: o.id })
                }}
              >
                {o.label}
              </CommandItem>
            ))}
          </CommandList>
        </Command>
      </>
    )
  } else {
    const meta = fieldMeta(step.field)
    const opLabel = operatorsFor(step.field).find((o) => o.id === step.op)?.label ?? ""
    body = (
      <>
        <Crumb onBack={back}>{meta.label} · {opLabel}</Crumb>
        {meta.kind === "string" && <StringValue meta={meta} onApply={finish} />}
        {meta.kind === "number" && <NumberValue meta={meta} op={step.op} onApply={finish} />}
        {meta.kind === "date" && <DateValue meta={meta} op={step.op as "within" | "older"} onApply={finish} />}
      </>
    )
  }

  return <div onKeyDown={onKeyDown}>{body}</div>
}

/** `+ Filter`: pick a field, an operator in plain words, then a value, and the chip appears. */
export const FieldChipPicker = forwardRef<HTMLButtonElement, { onApply: (spec: FieldSpec) => void }>(
  function FieldChipPicker({ onApply }, ref) {
    const [open, setOpen] = useState(false)
    return (
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger
          ref={ref}
          className="aurora-chip flex-shrink-0 whitespace-nowrap text-[11px] font-medium px-2.5 py-[2px] rounded-full inline-flex items-center gap-1 text-[var(--aurora-text-secondary)] hover:text-[var(--aurora-text)] motion-reduce:transition-none"
          aria-label="Add filter"
          onKeyDown={(e) => {
            // The app binds Space to play/pause globally; on this button it opens the picker instead.
            if (e.key === " ") {
              e.preventDefault()
              e.nativeEvent.stopPropagation()
              setOpen((o) => !o)
            }
          }}
        >
          <Plus className="h-3 w-3" strokeWidth={2.5} />
          Filter
        </PopoverTrigger>
        <PopoverContent
          align="start"
          className="w-[min(320px,calc(100vw-32px))] gap-0 p-0 overflow-hidden bg-[var(--aurora-surface-2)] shadow-[0_8px_30px_rgba(0,0,0,0.5)] ring-[var(--aurora-rim)] motion-reduce:!animate-none motion-reduce:!duration-0"
        >
          <PickerBody onApply={onApply} onClose={() => setOpen(false)} />
        </PopoverContent>
      </Popover>
    )
  },
)
