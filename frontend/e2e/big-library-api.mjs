// Times every request the window sends on a generated library, with the old and the new server in turns.
// Usage: node e2e/big-library-api.mjs --old <server> --new <server> --data <dir> --out <dir> --songs <n> [--reps 8]
// `--scan <folder>` also times a second scan of that folder, on an empty library in `--data`.
import { createHash } from "node:crypto"
import { API, args, libraries, report, startServer, stats, tables } from "./big-library-common.mjs"

const opts = args({ songs: {}, scan: {} })
const REPS = Number(opts.reps ?? 8)
const ROUNDS = 2
const sides = { old: opts.old, new: opts.new }
const inTurns = (round) => (round % 2 ? ["new", "old"] : ["old", "new"])

async function send(path, body) {
  const started = performance.now()
  const res = await fetch(`${API}/api${path}`, body && {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  })
  const text = await res.text()
  const ms = performance.now() - started
  if (!res.ok) throw new Error(`${path}: ${res.status} ${text.slice(0, 200)}`)
  return { ms, text }
}

const json = async (path) => JSON.parse((await send(path)).text)

const list = (more) => `/songs?${new URLSearchParams({ limit: "100", offset: "0", sort: "title", order: "asc", ...more })}`

/** The requests, named after what the person does. Needs a running server: the ids are its own. */
async function requests(songs) {
  const ids = (await json(list({ ids_only: "true" }))).data
  const playlists = (await json("/playlists")).data
  const smart = (await json("/smart-playlists")).data
  const albums = (await json("/albums")).data
  const tree = (await json("/folders")).data.folders
  // the folders the generator made: <root>/<top>/<artist>/<album>
  let node = tree[0]
  while (node.name !== "music") node = node.subfolders[0]
  const top = node.subfolders.find((f) => f.name === "Jazz")
  // the one folder with a namesake in another case: its answer is meant to change on Linux
  const rock = node.subfolders.find((f) => f.name === "Rock")
  const artist = top.subfolders[0]
  const folder = (path, recursive) => `/folders/songs?${new URLSearchParams({ path, limit: "100000", ...(recursive && { recursive: "true" }) })}`
  const album = albums.find((a) => a.song_count > 3 && a.album_name !== "Greatest Hits")
  const named = (name) => smart.find((s) => s.name === name).id
  const offset = String(Math.max(0, ids.length - 100))
  const filter = (query) => ["/filter", { query }]
  return [
    ["All Songs: first page", list()],
    ["All Songs: a middle page", list({ offset: String(Math.floor(ids.length / 2)) })],
    ["All Songs: last page", list({ offset })],
    ["All Songs: by artist", list({ sort: "artist" })],
    ["All Songs: by album", list({ sort: "album" })],
    ["All Songs: by duration, down", list({ sort: "duration", order: "desc" })],
    ["Recently Added", list({ sort: "created_at", order: "desc" })],
    ["Play All: the ids", list({ ids_only: "true" })],
    ["Play All: first 200 songs", "/songs/by-ids", { ids: ids.slice(0, 200) }],
    ["Play All: one batch of 5000", "/songs/by-ids", { ids: ids.slice(0, 5000) }],
    ["Search: one letter", list({ search: "a" })],
    ["Search: a word", list({ search: "lantern" })],
    ["Search: nothing found", list({ search: "zzzz" })],
    ["Side bar: playlists", "/playlists"],
    ["Side bar: tags", "/tags"],
    ["Side bar: smart playlists", "/smart-playlists"],
    ["Albums: the wall", "/albums"],
    ["Albums: one album", `/albums/${encodeURIComponent(album.album_name)}?${new URLSearchParams({ artist: album.album_artist })}`],
    ["Artists: the values", "/facets?field=artist"],
    ["Genres: the values", "/facets?field=genre"],
    ["Folders: the tree", "/folders"],
    ["Folders: one album folder", folder(artist.subfolders[0].path)],
    ["Folders: an artist, deep", folder(artist.path, true)],
    ["Folders: a top folder, deep", folder(top.path, true)],
    ["Folders: a top folder, flat", folder(top.path)],
    ["Folders: Rock, beside rock", folder(rock.path, true)],
    ["Mix: the index", "/library/index"],
    ["Tag: a common one", ...filter("tag00")],
    ["Tag: a rare one", ...filter("tag59")],
    ["Filter: a decade", ...filter("year:1990..1999")],
    ["Filter: not played in 90 days", ...filter("last_played:>90d")],
    ["Smart playlist: forgotten favourites", `/smart-playlists/${named("Forgotten favourites")}/songs`],
    ["Smart playlist: never played", `/smart-playlists/${named("Never played")}/songs`],
    [`Playlist of ${Math.floor(songs / 5)}`, `/playlists/${playlists.find((p) => p.name === "Everything good").id}`],
    ["History", "/history?limit=100"],
    ["One song", `/songs/${ids[0]}`],
  ].map(([name, path, body]) => ({ name, path, body, meant: name === "Folders: Rock, beside rock", old: [], new: [] }))
}

async function timeRequests() {
  const songs = Number(opts.songs)
  const library = libraries(opts.data)
  const upgrade = { name: "First start of the new version, the library upgraded", old: [], new: [] }
  const upgraded = await startServer(sides.new, opts.data, library.new)
  upgrade.new.push(upgraded.ms)
  await upgraded.stop()
  const first = await startServer(sides.old, opts.data, library.old)
  const all = await requests(songs)
  await first.stop()
  // an upgraded library says more of a song than the old one did: then only the number of rows has to be the same
  const upgradedTables = tables(opts.data, library.old) !== tables(opts.data, library.new)

  const startup = { name: "Server start to first answer", old: [], new: [] }
  for (let i = 0; i < 16; i++) {
    for (const side of inTurns(i)) {
      const server = await startServer(sides[side], opts.data, library[side])
      startup[side].push(server.ms)
      await server.stop()
    }
  }

  const answers = new Map()
  const memory = {}
  for (let round = 0; round < ROUNDS; round++) {
    for (const side of inTurns(round)) {
      const server = await startServer(sides[side], opts.data, library[side])
      for (const request of all) {
        for (let i = -1; i < REPS; i++) {
          const { ms, text } = await send(request.path, request.body)
          // the first is warm-up, and says what the answer is
          if (i >= 0) request[side].push(ms)
          else if (round === 0) {
            const answer = createHash("sha256").update(text).digest("hex")
            answers.set(`${side} ${request.name}`, answer)
            const { data } = JSON.parse(text)
            answers.set(`${side} ${request.name} rows`, Array.isArray(data) ? data.length : "")
            request.size ??= `${Math.round(text.length / 1024)} KB`
          }
        }
      }
      memory[side] = server.memory()
      await server.stop()
      console.log(`round ${round}: ${side} done`)
    }
  }
  let differing = 0
  for (const request of all) {
    const same = answers.get(`old ${request.name}`) === answers.get(`new ${request.name}`)
    const rows = `${answers.get(`old ${request.name} rows`)} → ${answers.get(`new ${request.name} rows`)} rows`
    const sameRows = answers.get(`old ${request.name} rows`) === answers.get(`new ${request.name} rows`)
    const fine = same || request.meant || (upgradedTables && sameRows)
    differing += fine ? 0 : 1
    const other = fine ? `differs as meant, ${rows}` : `**DIFFERENT**, ${rows}`
    request.note = `${same ? "same answer" : other}, ${request.size}`
  }
  const mb = (m) => `${m.now} / ${m.peak} / ${m.own}`
  const note = `Server memory MB (now / peak / own): old ${mb(memory.old)}, new ${mb(memory.new)}`
  report(opts.out, `api-${songs}`, `Server, ${songs} songs (ms)`, [upgrade, startup, ...all], { memory })
  report(opts.out, `memory-${songs}`, `${note}. Answers that differ: ${differing}`, [])
  if (differing) process.exitCode = 1
}

async function timeScan() {
  const rows = { name: "Second scan, nothing changed", old: [], new: [] }
  const firstScan = { name: "First scan", old: [], new: [] }
  for (const side of ["old", "new"]) {
    const server = await startServer(sides[side], `${opts.data}/${side}`)
    const first = await send("/scan", { folder_path: opts.scan })
    firstScan[side].push(first.ms)
    firstScan.note = `${firstScan.note ?? ""}${side} answer ${Math.round(first.text.length / 1024)} KB, memory peak ${server.memory().peak} MB. `
    for (let i = 0; i < 15; i++) rows[side].push((await send("/scan", { folder_path: opts.scan })).ms)
    await server.stop()
  }
  console.log("second scan", stats(rows.old), stats(rows.new))
  report(opts.out, "scan", "Scan of 20000 small files (ms)", [firstScan, rows])
}

await (opts.scan ? timeScan() : timeRequests())
