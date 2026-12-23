/* A typed rule in the words of Mix, or null where Mix has none for it. */
type Kind = "genre" | "era" | "artist" | "playlist" | "tag" | "length"

interface Term {
  kind: Kind
  value: string
  not: boolean
}

const LEAD: [Kind, string][] = [["era", "from the"], ["artist", "by"], ["playlist", "in"], ["tag", "tagged"], ["length", "at"]]
const LENGTHS: Record<string, string> = { "<180": "under 3 min", "180..300": "3 to 5 min", ">300": "over 5 min" }

function read(atom: string, tags: string[], playlists: string[]): Omit<Term, "not"> | null {
  const field = /^(genre|artist|year|duration):(["']?)(.+)\2$/i.exec(atom)
  if (field) {
    const [, name, , value] = field
    switch (name.toLowerCase()) {
      case "genre": return { kind: "genre", value }
      case "artist": return { kind: "artist", value }
      case "year": {
        const decade = /^(\d{3}0)\.\.(\d{3}9)$/.exec(value)
        return decade && Number(decade[2]) - Number(decade[1]) === 9 ? { kind: "era", value: `${decade[1]}s` } : null
      }
      default: return LENGTHS[value] ? { kind: "length", value: LENGTHS[value] } : null
    }
  }
  const bare = atom.replace(/^(["'])(.*)\1$/, "$2")
  const named = (names: string[]) => names.find((n) => n.toLowerCase() === bare.toLowerCase())
  const tag = named(tags)
  if (tag) return { kind: "tag", value: tag }
  const playlist = named(playlists)
  return playlist ? { kind: "playlist", value: playlist } : null
}

export function ruleInWords(query: string, tags: string[], playlists: string[]): string | null {
  const tokens = query.match(/[()]|(?:[^\s()"']|"[^"]*"|'[^']*')+/g) ?? []
  const terms: Term[] = []
  // terms joined by OR must be of one kind: "Jazz or Soul", never "calm or by Bach"
  let joint = "AND"
  let wanted = true
  let not = false
  for (const token of tokens) {
    if (token === "(" || token === ")") continue
    if (token === "AND" || token === "OR") {
      if (wanted) return null
      joint = token
      wanted = true
    } else if (token === "NOT") {
      not = true
    } else {
      const term = wanted ? read(token, tags, playlists) : null
      if (!term) return null
      const before = terms.at(-1)
      if (joint === "OR" && (not || before?.not || before?.kind !== term.kind)) return null
      terms.push({ ...term, not })
      wanted = false
      not = false
    }
  }
  if (wanted) return null
  const list = (kind: Kind) => terms.filter((t) => !t.not && t.kind === kind).map((t) => t.value)
  // the words between two of one kind: as they were joined
  const any = / OR /.test(query) ? " or " : " and "
  const parts = [list("genre").join(any) || "everything"]
  for (const [kind, lead] of LEAD) if (list(kind).length) parts.push(lead, list(kind).join(any))
  const out = terms.filter((t) => t.not).map((t) => t.value)
  if (out.length) parts.push("without", out.join(" or "))
  return parts.join(" ")
}
