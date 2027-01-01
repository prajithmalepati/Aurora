/* The library as typed columns. Everything a click needs is prepared here once (integer codes,
   folded search text, sort orders), so that filtering only walks arrays. */
import { api } from "@/lib/api"
import { artistKey, artistsOf, firstArtist } from "@/lib/artists"

export interface Named {
  id: number
  name: string
}

/** `GET /api/library/index`: one entry per song in every column, ordered by id, null where unknown. */
interface SongColumns {
  id: number[]
  title: (string | null)[]
  artist: (string | null)[]
  album: (string | null)[]
  album_artist: (string | null)[]
  year: (number | null)[]
  genre: (string | null)[]
  /** seconds */
  duration: (number | null)[]
  art: (string | null)[]
  artwork_url: (string | null)[]
  source: (string | null)[]
  color: (string | null)[]
  disc: (number | null)[]
  track: (number | null)[]
  tags: number[][]
  playlists: number[][]
}

export interface LibraryIndexData {
  songs: SongColumns
  tags: Named[]
  playlists: Named[]
}

export type GroupId = "genre" | "era" | "artist" | "playlist" | "tag" | "length"
export type Arrange = "colour" | "year" | "artist"

export interface FacetValue {
  /** genre in lower case, artist as in `artistKey`, "1990s" or "unknown", playlist or tag id, "short", "mid" or "long" */
  value: string
  /** `group:value`, which is how a pick names it */
  key: string
  /** as most songs spell it */
  label: string
  /** songs in the whole library that have it */
  total: number
  /** every way it is written, where that is more than one without looking at capitals */
  spellings?: string[]
}

interface Facet {
  /** in the order a menu lists them */
  values: FacetValue[]
  /** song i has the values `codes[offsets[i]..offsets[i + 1]]` */
  offsets: Int32Array
  codes: Int32Array
}

export interface LibraryIndex {
  size: number
  /** as the server sent them, for showing and playing songs */
  columns: SongColumns
  tags: Named[]
  playlists: Named[]
  id: Int32Array
  /** seconds, 0 where unknown */
  duration: Int32Array
  /** folded "title artist album" */
  search: string[]
  facets: Record<GroupId, Facet>
  /** song to cover: one cover per album, and one per song without an album */
  coverOf: Int32Array
  /** stable name of each cover */
  coverKey: string[]
  /** the song that stands for each cover: its first one with a picture */
  coverSong: Int32Array
  /** all songs in the order of each arrangement */
  order: Record<Arrange, Int32Array>
  /** all songs by disc, track and id: how they stand under their cover */
  trackOrder: Int32Array
}

const LETTERS: Record<string, string> = { ø: "o", ł: "l", đ: "d" }

/** Lower case without accents. Marks that are letters' own (kana, Indic vowels) stay. */
export function fold(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .normalize("NFC")
    .replace(/[øłđ]/g, (c) => LETTERS[c])
}

const LENGTHS: Record<string, string> = { short: "Under 3 min", mid: "3 to 5 min", long: "Over 5 min" }
const lengthOf = (seconds: number) => (seconds < 180 ? "short" : seconds <= 300 ? "mid" : "long")
const eraOf = (year: number | null) => (year ? `${Math.floor(year / 10) * 10}s` : "unknown")
/** "Rock/Hard Rock/Metal" are three, "Singer/Songwriter" is one. */
const genresOf = (genre: string | null) =>
  genre
    ? // eslint-disable-next-line no-control-regex -- tag files separate several genres with NUL
      genre.split(/[;\u0000]|(?<!\bsinger\s*)\/|\/(?!\s*songwriter)/i).map((g) => g.trim()).filter(Boolean)
    : []

const lower = (text: string | null) => (text ?? "").toLowerCase()
const compareText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)
const byCount = (a: FacetValue, b: FacetValue) => b.total - a.total || compareText(a.label, b.label)
const byValue = (a: FacetValue, b: FacetValue) => compareText(a.value, b.value)
const LENGTH_ORDER = Object.keys(LENGTHS)
const byLength = (a: FacetValue, b: FacetValue) => LENGTH_ORDER.indexOf(a.value) - LENGTH_ORDER.indexOf(b.value)

/** The most used spelling; the first one seen wins a tie. */
function commonest(spellings: Map<string, number>): string {
  let best = ""
  let most = 0
  for (const [text, songs] of spellings) if (songs > most) [best, most] = [text, songs]
  return best
}

function facet(
  group: GroupId,
  size: number,
  valuesOf: (song: number) => string[],
  label: (value: string) => string,
  sort: (a: FacetValue, b: FacetValue) => number,
  /** texts with the same result are one value */
  same: (text: string) => string = (text) => text,
): Facet {
  const found = new Map<string, number>()
  const values: FacetValue[] = []
  /** per value: how many songs write it each way, in the order first seen */
  const spellings: Map<string, number>[] = []
  const codes: number[] = []
  const offsets = new Int32Array(size + 1)
  for (let song = 0; song < size; song++) {
    const start = codes.length
    for (const text of new Set(valuesOf(song))) {
      const value = same(text)
      let code = found.get(value)
      if (code === undefined) {
        code = values.push({ value, key: `${group}:${value}`, label: "", total: 0 }) - 1
        found.set(value, code)
        spellings.push(new Map())
      }
      spellings[code].set(text, (spellings[code].get(text) ?? 0) + 1)
      if (codes.indexOf(code, start) >= 0) continue
      values[code].total++
      codes.push(code)
    }
    offsets[song + 1] = codes.length
  }
  values.forEach((v, code) => {
    v.label = label(commonest(spellings[code]))
    const ways = new Map([...spellings[code].keys()].map((text) => [lower(text), text]))
    if (ways.size > 1) v.spellings = [...ways.values()]
  })
  const sorted = [...values].sort(sort)
  const moved = new Int32Array(values.length)
  sorted.forEach((v, code) => (moved[found.get(v.value) as number] = code))
  return { values: sorted, offsets, codes: Int32Array.from(codes, (code) => moved[code]) }
}

/** An album artist that is no one. */
const NOBODY = /^(various( artists)?|va|v\.a\.|unknown( artist)?)$/i

function* buildFacets(data: LibraryIndexData): Generator<void, Record<GroupId, Facet>> {
  const { songs } = data
  const size = songs.id.length
  const linked = (group: GroupId, links: number[][], named: Named[]) => {
    const names = new Map(named.map((n) => [String(n.id), n.name]))
    return facet(group, size, (i) => links[i].map(String), (v) => names.get(v) ?? v, byCount)
  }
  const asIs = (value: string) => value
  const genre = facet("genre", size, (i) => genresOf(songs.genre[i]), asIs, byCount, lower)
  yield
  const era = facet("era", size, (i) => [eraOf(songs.year[i])], (v) => (v === "unknown" ? "Unknown year" : v), byValue)
  yield
  // a film's music director often stands with the album only
  const credits = artistsOf([...songs.artist, ...songs.album_artist])
  const artistsAt = (i: number) => {
    const named = new Map(credits[i].map((name) => [artistKey(name), name]))
    for (const name of credits[size + i]) if (!NOBODY.test(name) && !named.has(artistKey(name))) named.set(artistKey(name), name)
    return [...named.values()]
  }
  const artist = facet("artist", size, artistsAt, asIs, byCount, artistKey)
  yield
  const playlist = linked("playlist", songs.playlists, data.playlists)
  yield
  const tag = linked("tag", songs.tags, data.tags)
  yield
  const length = facet(
    "length",
    size,
    (i) => (songs.duration[i] === null ? [] : [lengthOf(songs.duration[i])]),
    (v) => LENGTHS[v],
    byLength,
  )
  return { genre, era, artist, playlist, tag, length }
}

/** What names the cover of song `i`. A picture is named by its hash, so it ties a compilation together. */
function coverName(songs: SongColumns, i: number): string {
  const album = lower(songs.album[i])
  if (!album) return `song:${songs.id[i]}`
  if (songs.album_artist[i]) return JSON.stringify(["albumartist", lower(songs.album_artist[i]), album])
  const picture = songs.art[i] || songs.artwork_url[i]
  if (picture) return JSON.stringify(["picture", picture, album])
  return JSON.stringify(["artist", lower(firstArtist(songs.artist[i] ?? "")), album])
}

function buildCovers(songs: SongColumns) {
  const size = songs.id.length
  const coverOf = new Int32Array(size)
  const coverKey: string[] = []
  const first: number[] = []
  const found = new Map<string, number>()
  const pictured = (i: number) => Boolean(songs.art[i] || songs.artwork_url[i])
  for (let i = 0; i < size; i++) {
    const key = coverName(songs, i)
    let cover = found.get(key)
    if (cover === undefined) {
      cover = coverKey.push(key) - 1
      found.set(key, cover)
      first.push(i)
    } else if (!pictured(first[cover]) && pictured(i)) first[cover] = i
    coverOf[i] = cover
  }
  return { coverOf, coverKey, coverSong: Int32Array.from(first) }
}

/** Sort key of a stored `oklch(L C H)` colour: hue in 18 steps, then black and white, then unread. */
function colourOf(text: string | null): [hue: number, light: number] {
  const m = text ? /^oklch\(\s*([\d.]+)\s+([\d.]+)\s+(-?[\d.]+)/.exec(text) : null
  if (!m) return [100, 0]
  const [light, chroma, hue] = [Number(m[1]), Number(m[2]), Number(m[3])]
  // the scanner raises every chroma to at least 0.08, so that floor means "no colour of its own"
  return [chroma <= 0.08 ? 99 : Math.floor((((hue % 360) + 360) % 360) / 20), light]
}

/** Each song's place among the artists, by name; songs without one come last. */
function artistRanks(artists: string[]): Int32Array {
  const collator = new Intl.Collator()
  const names = [...new Set(artists.filter(Boolean))].sort(collator.compare)
  const rank = new Map(names.map((name, i) => [name, i]))
  return Int32Array.from(artists, (a) => rank.get(a) ?? names.length)
}

function* buildOrders(
  songs: SongColumns,
  coverOf: Int32Array,
  coverSong: Int32Array,
): Generator<void, Record<Arrange, Int32Array>> {
  const size = songs.id.length
  const artist = artistRanks(songs.artist.map(lower))
  // one colour per cover, so that an album never splits
  const colours = Array.from(coverSong, (song) => colourOf(songs.color[song]))
  songs.color.forEach((text, i) => {
    if (colours[coverOf[i]][0] === 100) colours[coverOf[i]] = colourOf(text)
  })
  const all = Array.from({ length: size }, (_, i) => i)
  const sorted = (compare: (a: number, b: number) => number) =>
    Int32Array.from([...all].sort((a, b) => compare(a, b) || coverOf[a] - coverOf[b] || a - b))
  const year = (i: number) => songs.year[i] || 9999
  yield
  const colour = sorted((a, b) => {
    const [x, y] = [colours[coverOf[a]], colours[coverOf[b]]]
    return x[0] - y[0] || x[1] - y[1]
  })
  yield
  const byYear = sorted((a, b) => year(a) - year(b) || artist[a] - artist[b])
  yield
  const byArtist = sorted((a, b) => artist[a] - artist[b] || (songs.year[a] || 0) - (songs.year[b] || 0))
  return { colour, year: byYear, artist: byArtist }
}

/** A song without a disc is on the first; one without a track comes after those that have one. */
function byTrack(songs: SongColumns): Int32Array {
  const disc = songs.disc.map((d) => d ?? 1)
  const track = songs.track.map((t) => t ?? Number.MAX_SAFE_INTEGER)
  const all = Array.from({ length: songs.id.length }, (_, i) => i)
  return Int32Array.from(all.sort((a, b) => disc[a] - disc[b] || track[a] - track[b] || a - b))
}

/** The index in steps, so that the window can answer between them: in a very large library all of it takes long. */
function* indexSteps(data: LibraryIndexData): Generator<void, LibraryIndex> {
  const { songs } = data
  const covers = buildCovers(songs)
  yield
  const facets = yield* buildFacets(data)
  yield
  const search = songs.id.map((_, i) => fold(`${songs.title[i] ?? ""} ${songs.artist[i] ?? ""} ${songs.album[i] ?? ""}`))
  yield
  const order = yield* buildOrders(songs, covers.coverOf, covers.coverSong)
  yield
  return {
    size: songs.id.length,
    columns: songs,
    tags: data.tags,
    playlists: data.playlists,
    id: Int32Array.from(songs.id),
    duration: Int32Array.from(songs.duration, (d) => d ?? 0),
    search,
    facets,
    ...covers,
    order,
    trackOrder: byTrack(songs),
  }
}

export function buildIndex(data: LibraryIndexData): LibraryIndex {
  const steps = indexSteps(data)
  let step = steps.next()
  while (!step.done) step = steps.next()
  return step.value
}

/** How long the index is built before the window gets to answer. */
const STRETCH = 12

/** Lets the window answer. A message, not a timer: a hidden window stretches timers to a second each. */
const breathe = () =>
  new Promise<void>((done) => {
    const { port1, port2 } = new MessageChannel()
    port1.onmessage = () => {
      port1.close()
      done()
    }
    port2.postMessage(null)
  })

export async function loadIndex(now = () => performance.now(), pause = breathe): Promise<LibraryIndex> {
  const response = await api.get<{ data: LibraryIndexData }>("/library/index")
  const steps = indexSteps(response.data)
  let since = now()
  let step = steps.next()
  while (!step.done) {
    if (now() - since >= STRETCH) {
      await pause()
      since = now()
    }
    step = steps.next()
  }
  return step.value
}
