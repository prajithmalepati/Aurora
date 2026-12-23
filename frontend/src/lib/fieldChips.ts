/**
 * Field chips: pure helpers that turn a picker choice into a query term
 * (`played:>5`), parse such a term back into a chip model, and word it for
 * people ("Played more than 5 times").
 *
 * No React, no stores. The Rust engine is the only real parser: everything
 * emitted here is verified against it in chipStateRoundTrip.test.ts.
 */

export type FieldKind = "number" | "date" | "string"

export type FieldId =
  | "played" | "last_played" | "added" | "duration" | "bitrate" | "samplerate" | "bitdepth"
  | "format" | "artist" | "albumartist" | "album" | "title" | "genre" | "year" | "track" | "tagcount"

export interface FieldMeta {
  id: FieldId
  label: string
  kind: FieldKind
  /** Unit shown after a number value in the label and next to the stepper. */
  unit?: string
  /** Fields the server can list distinct values for (GET /api/facets). */
  facet?: boolean
  /** Date fields that accept `never`. */
  allowsNever?: boolean
}

export const FIELDS: FieldMeta[] = [
  { id: "played", label: "Play count", kind: "number" },
  { id: "last_played", label: "Last played", kind: "date", allowsNever: true },
  { id: "added", label: "Date added", kind: "date" },
  { id: "duration", label: "Duration", kind: "number", unit: "min" },
  { id: "bitrate", label: "Bitrate", kind: "number", unit: "kbps" },
  { id: "samplerate", label: "Sample rate", kind: "number", unit: "Hz" },
  { id: "bitdepth", label: "Bit depth", kind: "number", unit: "bit" },
  { id: "format", label: "Format", kind: "string", facet: true },
  { id: "artist", label: "Artist", kind: "string", facet: true },
  { id: "albumartist", label: "Album artist", kind: "string", facet: true },
  { id: "album", label: "Album", kind: "string", facet: true },
  { id: "title", label: "Title", kind: "string" },
  { id: "genre", label: "Genre", kind: "string", facet: true },
  { id: "year", label: "Year", kind: "number" },
  { id: "track", label: "Track number", kind: "number" },
  { id: "tagcount", label: "Number of tags", kind: "number" },
]

const FIELD_BY_ID = new Map(FIELDS.map((f) => [f.id, f]))

export function fieldMeta(id: FieldId): FieldMeta {
  return FIELD_BY_ID.get(id) as FieldMeta
}

export type NumOp = "gt" | "gte" | "lt" | "lte" | "eq" | "between"
export type DateOp = "within" | "older" | "never"
export type StringOp = "contains"
export type FieldOp = NumOp | DateOp | StringOp
export type AgoUnit = "d" | "w" | "m" | "y"

export interface OperatorMeta { id: FieldOp; label: string }

const NUMBER_OPS: OperatorMeta[] = [
  { id: "gt", label: "more than" },
  { id: "gte", label: "at least" },
  { id: "lt", label: "less than" },
  { id: "lte", label: "at most" },
  { id: "eq", label: "exactly" },
  { id: "between", label: "between" },
]
const DATE_OPS: OperatorMeta[] = [
  { id: "within", label: "in the last" },
  { id: "older", label: "more than … ago" },
  { id: "never", label: "never" },
]
const STRING_OPS: OperatorMeta[] = [{ id: "contains", label: "contains" }]

export function operatorsFor(field: FieldId): OperatorMeta[] {
  const meta = fieldMeta(field)
  if (meta.kind === "number") return NUMBER_OPS
  if (meta.kind === "string") return STRING_OPS
  return meta.allowsNever ? DATE_OPS : DATE_OPS.filter((o) => o.id !== "never")
}

/** A fully chosen predicate. Numbers are in the engine's own unit (duration: seconds). */
export type FieldSpec =
  | { field: FieldId; op: "gt" | "gte" | "lt" | "lte" | "eq"; n: number }
  | { field: FieldId; op: "between"; a: number; b: number }
  | { field: FieldId; op: "within" | "older"; n: number; unit: AgoUnit }
  | { field: FieldId; op: "never" }
  | { field: FieldId; op: "contains"; text: string }

export interface FieldChipModel {
  spec: FieldSpec
  negated: boolean
}

const NUM_SYMBOL: Record<"gt" | "gte" | "lt" | "lte" | "eq", string> = {
  gt: ">", gte: ">=", lt: "<", lte: "<=", eq: "",
}

const isUint = (n: number) => Number.isInteger(n) && n >= 0

/** Quote a string value when it is anything but a plain word. */
function quoteValue(text: string): string | null {
  if (text.includes('"')) return null
  if (/^[A-Za-z0-9_-]+$/.test(text)) return text
  return `"${text}"`
}

/** Can this text be written into a query? (no double quote; not blank) */
export function isTextRepresentable(text: string): boolean {
  return text.trim() !== "" && !text.includes('"')
}

/** The query term for a spec, or null when it cannot be expressed. */
export function buildTerm(spec: FieldSpec): string | null {
  const name = spec.field
  switch (spec.op) {
    case "gt": case "gte": case "lt": case "lte": case "eq":
      return isUint(spec.n) ? `${name}:${NUM_SYMBOL[spec.op]}${spec.n}` : null
    case "between":
      return isUint(spec.a) && isUint(spec.b) && spec.a <= spec.b ? `${name}:${spec.a}..${spec.b}` : null
    case "within":
      return isUint(spec.n) && spec.n > 0 ? `${name}:<${spec.n}${spec.unit}` : null
    case "older":
      return isUint(spec.n) && spec.n > 0 ? `${name}:>${spec.n}${spec.unit}` : null
    case "never":
      return `${name}:never`
    case "contains": {
      const text = spec.text.trim()
      if (!isTextRepresentable(text)) return null
      const v = quoteValue(text)
      return v === null ? null : `${name}:${v}`
    }
  }
}

/** The term as stored in a query, with NOT when the chip is excluded. */
export function buildQueryTerm(model: FieldChipModel): string | null {
  const term = buildTerm(model.spec)
  if (term === null) return null
  return model.negated ? `NOT ${term}` : term
}

const FIELD_IDS = new Set<string>(FIELDS.map((f) => f.id))
const TERM_RE = /^([A-Za-z_]+):(.*)$/s

/** Parse `played:>5` / `NOT artist:"aphex twin"` back into a chip model. Null when it is not a well-formed field term. */
export function parseTerm(raw: string): FieldChipModel | null {
  let text = raw.trim()
  let negated = false
  const not = /^NOT\s+/i.exec(text)
  if (not) {
    negated = true
    text = text.slice(not[0].length)
  }
  const m = TERM_RE.exec(text)
  if (!m) return null
  const field = m[1].toLowerCase()
  if (!FIELD_IDS.has(field)) return null
  const id = field as FieldId
  const meta = fieldMeta(id)
  let value = m[2]
  if (value === "") return null

  if (meta.kind === "string") {
    const q = /^(["'])(.*)\1$/s.exec(value)
    if (q) value = q[2]
    if (value === "") return null
    return { spec: { field: id, op: "contains", text: value }, negated }
  }

  if (meta.kind === "date") {
    if (value.toLowerCase() === "never") {
      return meta.allowsNever ? { spec: { field: id, op: "never" }, negated } : null
    }
    const d = /^([<>])(\d+)([dwmy])$/i.exec(value)
    if (!d) return null
    const n = Number(d[2])
    if (n <= 0) return null
    const unit = d[3].toLowerCase() as AgoUnit
    return { spec: { field: id, op: d[1] === "<" ? "within" : "older", n, unit }, negated }
  }

  const r = /^(\d+)\.\.(\d+)$/.exec(value)
  if (r) {
    const a = Number(r[1])
    const b = Number(r[2])
    if (a > b) return null
    return { spec: { field: id, op: "between", a, b }, negated }
  }
  const n = /^(>=|<=|>|<|=)?(\d+)$/.exec(value)
  if (!n) return null
  const op = ({ ">": "gt", ">=": "gte", "<": "lt", "<=": "lte", "=": "eq", "": "eq" } as const)[
    (n[1] ?? "") as ">" | ">=" | "<" | "<=" | "=" | ""
  ]
  return { spec: { field: id, op, n: Number(n[2]) }, negated }
}

// ── Labels ───────────────────────────────────────────────────────────────

const OP_WORDS: Record<"gt" | "gte" | "lt" | "lte" | "eq", string> = {
  gt: "more than", gte: "at least", lt: "less than", lte: "at most", eq: "exactly",
}

const UNIT_WORDS: Record<AgoUnit, [string, string]> = {
  d: ["day", "days"], w: ["week", "weeks"], m: ["month", "months"], y: ["year", "years"],
}

/** 360 -> "6:00", 95 -> "1:35". */
export function formatSeconds(total: number): string {
  const m = Math.floor(total / 60)
  const s = total % 60
  return `${m}:${String(s).padStart(2, "0")}`
}

function amount(field: FieldId, n: number): string {
  if (field === "duration") return formatSeconds(n)
  const unit = fieldMeta(field).unit
  return unit ? `${n} ${unit}` : String(n)
}

function pluralUnit(n: number, unit: AgoUnit): string {
  return `${n} ${UNIT_WORDS[unit][n === 1 ? 0 : 1]}`
}

/** Readable label for the chip: "Played more than 5 times", "Genre contains jazz". */
export function labelFor(spec: FieldSpec): string {
  const meta = fieldMeta(spec.field)
  switch (spec.op) {
    case "never":
      return `${meta.label}: never`
    case "contains":
      return `${meta.label} contains ${spec.text}`
    case "within":
      return `${meta.label === "Date added" ? "Added" : meta.label} in the last ${pluralUnit(spec.n, spec.unit)}`
    case "older":
      return `${meta.label === "Date added" ? "Added" : meta.label} more than ${pluralUnit(spec.n, spec.unit)} ago`
    case "between":
      if (spec.field === "played") return `Played ${spec.a} to ${spec.b} times`
      return `${meta.label} between ${amount(spec.field, spec.a)} and ${amount(spec.field, spec.b)}`
    default: {
      if (spec.field === "played") {
        return `Played ${OP_WORDS[spec.op]} ${spec.n} ${spec.n === 1 ? "time" : "times"}`
      }
      return `${meta.label} ${OP_WORDS[spec.op]} ${amount(spec.field, spec.n)}`
    }
  }
}

/** Chip label from a stored term; null when the term is not one of ours. */
export function labelForTerm(term: string): string | null {
  const model = parseTerm(term)
  return model ? labelFor(model.spec) : null
}

// ── Duration helper (the picker types minutes, the engine wants seconds) ──

export const minutesToSeconds = (min: number): number => Math.round(min * 60)
