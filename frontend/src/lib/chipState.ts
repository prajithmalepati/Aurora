/**
 * Three-state chip state logic for QueryBuilder.
 *
 * Pure functions — no Zustand, no React. Testable in isolation.
 *
 * Architecture:
 *   parseChipStates(query, knownAtoms) → { states, isCustom }
 *   canonicalizeQuery(includes, excludes) → query string
 *   toggleAtom(query, atom, knownAtoms, shiftHeld?) → new query
 *   isAtomRepresentable(atom) → boolean
 *
 * Brief: G3/E1 — Three-state tag chips
 */

export type ChipState = "neutral" | "included" | "excluded"

export interface ParsedChips {
  /** Per-atom chip state, keyed by atom name (same names as input `knownAtoms`). */
  states: Map<string, ChipState>
  /** True when the query contains OR, parens, or unknown terms — chips go neutral. */
  isCustom: boolean
}

// ── Engine-safe identifier check ─────────────────────────────────────────

/**
 * The Rust filter engine's bare identifier grammar:
 *   [A-Za-z_][A-Za-z0-9_:]*
 *
 * Operator words (AND, OR, NOT) are reserved case-insensitively.
 */
const BARE_SAFE_RE = /^[A-Za-z_][A-Za-z0-9_]*$/
const OPERATOR_WORDS = new Set(["and", "or", "not"])

function isBareSafe(atom: string): boolean {
  if (!BARE_SAFE_RE.test(atom)) return false
  if (OPERATOR_WORDS.has(atom.toLowerCase())) return false
  return true
}

/**
 * Check if an atom can be represented in the filter grammar.
 * Atoms containing BOTH double and single quotes are unrepresentable.
 */
export function isAtomRepresentable(atom: string): boolean {
  return !(atom.includes('"') && atom.includes("'"))
}

// ── Reserved field terms ─────────────────────────────────────────────────────

/**
 * Names the engine reserves for field predicates (`played:>5`). Only the names
 * live here: the chips never interpret a field term, they carry it through
 * verbatim and the Rust engine is the only thing that parses it.
 */
const FIELD_NAMES = [
  "played", "last_played", "added", "duration", "bitrate", "samplerate", "bitdepth",
  "format", "artist", "albumartist", "album", "title", "genre", "year", "track", "tagcount",
]
const FIELD_PREFIX_RE = new RegExp(`^(?:${FIELD_NAMES.join("|")}):`, "i")

/**
 * If a reserved `name:` starts at `i`, read the whole term (the value is a
 * quoted string or a run up to whitespace or one of `( ) & | ~ "`) and return
 * it verbatim with the index after it. Otherwise null.
 */
function readFieldTerm(query: string, i: number): { value: string; next: number } | null {
  const m = FIELD_PREFIX_RE.exec(query.slice(i))
  if (!m) return null
  const valueStart = i + m[0].length
  const first = query[valueStart]
  if (first === '"' || first === "'") {
    const end = query.indexOf(first, valueStart + 1)
    if (end === -1) return null
    return { value: query.slice(i, end + 1), next: end + 1 }
  }
  let j = valueStart
  while (j < query.length && !/[\s()&|~"]/.test(query[j])) j++
  if (j === valueStart) return null
  return { value: query.slice(i, j), next: j }
}

// ── Tokeniser ────────────────────────────────────────────────────────────────

type Token =
  | { kind: "atom"; value: string }   // bare or quoted atom
  | { kind: "field"; value: string }  // reserved field term, kept verbatim (played:>5, artist:"aphex twin")
  | { kind: "AND" }
  | { kind: "OR" }
  | { kind: "NOT" }
  | { kind: "LPAREN" }
  | { kind: "RPAREN" }

/**
 * Tokenise a query string into a flat token list.
 * Quoted strings (both double and single) are recognised as a single atom token.
 * Bare words are matched case-insensitively against the operator vocabulary AND/OR/NOT.
 *
 * Note: the Rust engine lowercases quoted atoms; we preserve original case
 * for display but match case-insensitively against known atoms.
 */
function tokenise(query: string): Token[] {
  const tokens: Token[] = []
  let i = 0
  const len = query.length

  while (i < len) {
    // skip whitespace
    if (/\s/.test(query[i])) { i++; continue }

    // quoted string → atom (double or single quotes)
    if (query[i] === '"' || query[i] === "'") {
      const quote = query[i]
      const end = query.indexOf(quote, i + 1)
      if (end === -1) {
        // unmatched quote — treat rest as atom
        tokens.push({ kind: "atom", value: query.slice(i + 1) })
        break
      }
      tokens.push({ kind: "atom", value: query.slice(i + 1, end) })
      i = end + 1
      continue
    }

    // parens (single-char tokens)
    if (query[i] === '(') { tokens.push({ kind: "LPAREN" }); i++; continue }
    if (query[i] === ')') { tokens.push({ kind: "RPAREN" }); i++; continue }

    // reserved field term: passthrough, never an atom
    const field = readFieldTerm(query, i)
    if (field) {
      tokens.push({ kind: "field", value: field.value })
      i = field.next
      continue
    }

    // bare word
    let j = i
    while (j < len && !/\s/.test(query[j]) && query[j] !== '"' && query[j] !== "'" && query[j] !== '(' && query[j] !== ')') {
      j++
    }
    const word = query.slice(i, j)

    // Check operators — case-insensitive (matching Rust engine behavior)
    const upper = word.toUpperCase()
    if (upper === "AND") { tokens.push({ kind: "AND" }); i = j; continue }
    if (upper === "OR")  { tokens.push({ kind: "OR" });  i = j; continue }
    if (upper === "NOT") { tokens.push({ kind: "NOT" }); i = j; continue }

    // Otherwise it's an atom (bare word)
    tokens.push({ kind: "atom", value: word })
    i = j
  }

  return tokens
}

// ── Parser ───────────────────────────────────────────────────────────────────

interface ParsedQuery {
  /** Includes in order of appearance. */
  includes: string[]
  /** Excludes in order of appearance. */
  excludes: string[]
  /** Field terms (and their NOT), verbatim, in order of appearance. */
  passthrough: string[]
  /** True if the query is NOT a pure conjunction of known atoms. */
  isCustom: boolean
}

/**
 * Parse a query into includes/excludes.
 * A "canonical" query is a conjunction (AND-only) of known atoms,
 * where some are prefixed with NOT.
 *
 * Reserved field terms (played:>5, artist:"aphex twin") are carried in
 * `passthrough` and do not make the query custom.
 *
 * Returns isCustom=true if:
 *   - OR or parens are present
 *   - any atom is not in knownAtoms
 */
function parseQuery(query: string, knownAtoms: string[]): ParsedQuery {
  if (!query.trim()) {
    return { includes: [], excludes: [], passthrough: [], isCustom: false }
  }

  const tokens = tokenise(query)
  const normalised = knownAtoms.map((a) => a.toLowerCase())

  const includes: string[] = []
  const excludes: string[] = []
  const passthrough: string[] = []
  let isCustom = false
  let expectNot = false

  for (const token of tokens) {
    switch (token.kind) {
      case "OR":
      case "LPAREN":
      case "RPAREN":
        isCustom = true
        break
      case "NOT":
        expectNot = true
        break
      case "AND":
        // AND is the expected separator — just consume
        break
      case "field":
        // Field terms never make a query custom: they ride along untouched.
        passthrough.push(expectNot ? `NOT ${token.value}` : token.value)
        expectNot = false
        break
      case "atom": {
        const idx = normalised.indexOf(token.value.toLowerCase())
        if (idx === -1) {
          // Unknown atom — custom mode
          isCustom = true
        } else {
          const atomName = knownAtoms[idx]
          if (expectNot) {
            excludes.push(atomName)
          } else {
            includes.push(atomName)
          }
        }
        expectNot = false
        break
      }
    }
  }

  return { includes, excludes, passthrough, isCustom }
}

// ── Public API ───────────────────────────────────────────────────────────────

/**
 * Determine chip states from a query string.
 *
 * - If the query is a pure conjunction of known atoms → chips show include/exclude state.
 * - If OR, parens, or unknown terms are present → custom mode, all chips neutral.
 */
export function parseChipStates(query: string, knownAtoms: string[]): ParsedChips {
  const { includes, excludes, isCustom } = parseQuery(query, knownAtoms)

  const states = new Map<string, ChipState>()
  for (const atom of knownAtoms) {
    states.set(atom, "neutral")
  }

  if (!isCustom) {
    for (const atom of includes) {
      states.set(atom, "included")
    }
    for (const atom of excludes) {
      states.set(atom, "excluded")
    }
  }

  return { states, isCustom }
}

/**
 * Build a canonical query string from includes and excludes.
 *
 * Rules:
 *   - Includes come first, joined with AND
 *   - Then excludes, each prefixed with NOT, joined with AND
 *   - Passthrough field terms follow the includes, verbatim
 *   - Atoms are quoted per engine grammar (see quoteIfNeeded)
 *   - Unrepresentable atoms (containing both quote chars) are skipped
 */
export function canonicalizeQuery(
  includes: string[],
  excludes: string[],
  passthrough: string[] = [],
): string {
  const parts: string[] = []

  for (const atom of includes) {
    const quoted = quoteIfNeeded(atom)
    if (quoted !== null) parts.push(quoted)
  }
  // Field terms are re-emitted verbatim, between includes and excludes.
  parts.push(...passthrough)
  for (const atom of excludes) {
    const quoted = quoteIfNeeded(atom)
    if (quoted !== null) parts.push(`NOT ${quoted}`)
  }

  return parts.join(" AND ")
}

/**
 * Toggle an atom's state in the query.
 *
 * Cycle: neutral → included → excluded → neutral
 * Shift-click: goes directly to excluded (or removes if already excluded).
 *
 * If the current query is in custom mode (OR/parens/unknown terms),
 * falls back to appendTerm behavior — appends the atom with AND.
 *
 * Returns null if the atom is unrepresentable (contains both quote chars).
 */
export function toggleAtom(
  currentQuery: string,
  atom: string,
  knownAtoms: string[],
  shiftHeld: boolean = false,
): string | null {
  if (!isAtomRepresentable(atom)) return null

  const { includes, excludes, passthrough, isCustom } = parseQuery(currentQuery, knownAtoms)

  if (isCustom) {
    // Custom mode — append term, but strip trailing operators first
    let trimmed = currentQuery.trim()
    // Strip trailing operators (AND, OR, NOT) repeatedly to prevent
    // "X OR AND Y" or "rock OR NOT AND jazz" malformation
    let prev = ""
    while (prev !== trimmed) {
      prev = trimmed
      trimmed = trimmed.replace(/\s+(AND|OR|NOT)\s*$/i, "").trim()
    }
    // Also handle bare trailing operator (e.g., just "OR")
    if (/^(AND|OR|NOT)$/i.test(trimmed)) {
      trimmed = ""
    }
    const quoted = quoteIfNeeded(atom)
    if (quoted === null) return null
    if (!trimmed) return quoted
    return `${trimmed} AND ${quoted}`
  }

  const incIdx = includes.indexOf(atom)
  const excIdx = excludes.indexOf(atom)

  if (incIdx !== -1) {
    // Currently included
    if (shiftHeld) {
      // Move to excluded
      includes.splice(incIdx, 1)
      excludes.push(atom)
    } else {
      // Cycle: included → excluded
      includes.splice(incIdx, 1)
      excludes.push(atom)
    }
  } else if (excIdx !== -1) {
    // Currently excluded → remove (neutral)
    excludes.splice(excIdx, 1)
  } else {
    // Currently neutral
    if (shiftHeld) {
      excludes.push(atom)
    } else {
      includes.push(atom)
    }
  }

  return canonicalizeQuery(includes, excludes, passthrough)
}

// ── Field terms (played:>5) ──────────────────────────────────────────────────

/**
 * The field terms in a query, verbatim and in order (excluded ones carry their
 * `NOT `). `isCustom` is true when the query is not a plain conjunction, in
 * which case the chips stand down and the text input is the editor.
 */
export function parseFieldTerms(
  query: string,
  knownAtoms: string[],
): { terms: string[]; isCustom: boolean } {
  const { passthrough, isCustom } = parseQuery(query, knownAtoms)
  return { terms: passthrough, isCustom }
}

/** Strip trailing operators so a term can be appended to a hand-edited query. */
function trimTrailingOperators(query: string): string {
  let trimmed = query.trim()
  let prev = ""
  while (prev !== trimmed) {
    prev = trimmed
    trimmed = trimmed.replace(/\s+(AND|OR|NOT)\s*$/i, "").trim()
  }
  return /^(AND|OR|NOT)$/i.test(trimmed) ? "" : trimmed
}

/**
 * Add a field term (already built by fieldChips.buildQueryTerm). A term that is
 * already present is left alone. In custom mode the term is appended with AND.
 */
export function addFieldTerm(query: string, term: string, knownAtoms: string[]): string {
  const { includes, excludes, passthrough, isCustom } = parseQuery(query, knownAtoms)
  if (isCustom) {
    const trimmed = trimTrailingOperators(query)
    return trimmed ? `${trimmed} AND ${term}` : term
  }
  if (passthrough.includes(term)) return canonicalizeQuery(includes, excludes, passthrough)
  return canonicalizeQuery(includes, excludes, [...passthrough, term])
}

/**
 * Cycle one field term in place: included -> excluded -> removed. The term keeps
 * its slot among the other field terms, so a chip never moves while cycling.
 * Returns null when the query is custom or the term is not present.
 */
export function cycleFieldTerm(query: string, term: string, knownAtoms: string[]): string | null {
  const { includes, excludes, passthrough, isCustom } = parseQuery(query, knownAtoms)
  if (isCustom) return null
  const idx = passthrough.indexOf(term)
  if (idx === -1) return null
  const next = [...passthrough]
  if (/^NOT\s/i.test(term)) next.splice(idx, 1)
  else next[idx] = `NOT ${term}`
  return canonicalizeQuery(includes, excludes, next)
}

/** Remove one field term outright (Backspace/Delete on a focused chip). */
export function removeFieldTerm(query: string, term: string, knownAtoms: string[]): string | null {
  const { includes, excludes, passthrough, isCustom } = parseQuery(query, knownAtoms)
  if (isCustom) return null
  const idx = passthrough.indexOf(term)
  if (idx === -1) return null
  const next = [...passthrough]
  next.splice(idx, 1)
  return canonicalizeQuery(includes, excludes, next)
}

// ── Helpers ──────────────────────────────────────────────────────────────────

/**
 * Quote an atom for the Rust filter engine's grammar.
 *
 * Bare output: only for exact engine-safe identifiers ([A-Za-z_][A-Za-z0-9_:]*)
 * that are not AND/OR/NOT (case-insensitive).
 *
 * Quoted output:
 *   - "..." for atoms that need quoting and don't contain double quotes
 *   - '...' for atoms that contain double quotes (single-quote form)
 *   - null for atoms containing both quote chars (unrepresentable)
 */
function quoteIfNeeded(atom: string): string | null {
  // Unrepresentable: contains both quote characters
  if (atom.includes('"') && atom.includes("'")) {
    return null
  }

  // Bare-safe: engine grammar identifier, not an operator word
  if (isBareSafe(atom)) {
    return atom
  }

  // Must quote — prefer double quotes, use single if atom contains double
  if (atom.includes('"')) {
    return `'${atom}'`
  }
  return `"${atom}"`
}
