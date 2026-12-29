// A small Audius: a dozen songs nobody made, two genres, a search, covers and sound, as much as Aurora asks for.
import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"

const SONGS = [
  ["Slow Harbour", "Marlo Finch", "Electronic", 45], ["Paper Lanterns", "Ines & the Tide", "Pop", 20],
  ["Night Bus Home", "Koba", "Electronic", 5], ["Salt on the Window", "Tessa Vale", "Folk", 5],
  ["Copper Sky", "The Low Lamps", "Rock", 45], ["Second Floor", "Dune Parade", "House", 20],
  ["Rain Check", "Oro Lind", "Jazz", 45], ["Glasshouse", "Mina Sorrel", "Pop", 45],
  ["Leaving Kestrel Road", "Fen Harker", "Folk", 45], ["Afterglow Motel", "Juno Pike", "Electronic", 45],
  ["Seven Quiet Rooms with a Very Long Name That Does Not Fit Its Line on Any Window", "A Maker with Quite a Long Name", "Ambient", 45],
  ["Undertow", "Marlo Finch", "Techno", 45],
]

export async function fakeAudius(port) {
  const files = mkdtempSync(join(tmpdir(), "aurora-e2e-audius-"))
  const make = (...options) => execFileSync("ffmpeg", ["-loglevel", "error", "-y", ...options])
  for (const seconds of [5, 20, 45]) {
    make("-f", "lavfi", "-i", `sine=frequency=${300 + seconds * 5}:duration=${seconds}`, "-b:a", "128k", join(files, `${seconds}.mp3`))
  }
  SONGS.forEach((_, i) => make("-f", "lavfi", "-i", `gradients=s=480x480:seed=${i * 7 + 3}:n=3`, "-frames:v", "1", join(files, `${i}.jpg`)))

  const state = { mode: "ok", cut: false, asked: [], gone: new Set() }
  const here = `http://127.0.0.1:${port}`
  const track = ([title, name, genre, duration], i) => ({
    id: `song${i}`, title, duration, genre, is_delete: false, is_available: true, access: { stream: true, download: false },
    allowed_api_keys: null, user: { name },
    // the first host has lost the second picture
    artwork: { "480x480": `${here}/${i === 1 ? "lost" : "content"}/${i}.jpg`, mirrors: [`${here}/second`] },
  })
  const all = () => [...SONGS.map(track), { ...track(["Only Elsewhere", "Nobody", "Pop", 5], 0), id: "reserved", allowed_api_keys: ["another app"] }]

  const sound = (req, res, seconds) => {
    const bytes = readFileSync(join(files, `${seconds}.mp3`))
    const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? "")
    const from = range ? Number(range[1]) : 0
    const to = range?.[2] ? Math.min(Number(range[2]), bytes.length - 1) : bytes.length - 1
    res.writeHead(range ? 206 : 200, {
      "Content-Type": "audio/mpeg", "Accept-Ranges": "bytes", "Content-Length": to - from + 1, ETag: `"${seconds}"`,
      ...(range ? { "Content-Range": `bytes ${from}-${to}/${bytes.length}` } : {}),
    })
    if (!state.cut) return res.end(bytes.subarray(from, to + 1))
    state.cut = false
    res.write(bytes.subarray(from, from + Math.floor((to - from) / 3)), () => setTimeout(() => res.destroy(), 300))
  }

  const server = createServer((req, res) => {
    const url = new URL(req.url, here)
    const path = url.pathname.replace(/^\/v1/, "")
    const json = (body, status = 200) => {
      res.writeHead(status, { "Content-Type": "application/json" })
      res.end(typeof body === "string" ? body : JSON.stringify(body))
    }
    const picture = /^\/(?:content|second\/lost|second\/content)\/(\d+)\.jpg$/.exec(path)
    if (picture) {
      res.writeHead(200, { "Content-Type": "image/jpeg" })
      return res.end(readFileSync(join(files, `${picture[1]}.jpg`)))
    }
    state.asked.push(path + url.search)
    const stream = /^\/tracks\/song(\d+)\/stream$/.exec(path)
    if (stream) {
      if (state.gone.has(Number(stream[1]))) return json({ error: "not found" }, 404)
      res.writeHead(302, { Location: `${here}/file/${SONGS[stream[1]][3]}` })
      return res.end()
    }
    if (path.startsWith("/file/")) return sound(req, res, path.slice(6))
    if (state.mode === "slow") return void setTimeout(() => answer(), 6000)
    answer()
    function answer() {
      if (state.mode === "nonsense") return json("<html>We will be back soon</html>")
      const genre = url.searchParams.get("genre")
      const words = url.searchParams.get("query")?.toLowerCase()
      if (path === "/tracks/trending") return json({ data: all().filter((t) => !genre || t.genre === genre) })
      if (path === "/tracks/search") return json({ data: all().filter((t) => `${t.title} ${t.user.name}`.toLowerCase().includes(words)) })
      json({ error: "not found" }, 404)
    }
  })
  const listen = () => new Promise((done, fail) => server.once("error", fail).listen(port, "127.0.0.1", done))
  const gone = () => new Promise((done) => { server.close(done); server.closeAllConnections() })
  await listen()
  return {
    state,
    /** Nothing answers until `back`. */
    gone,
    back: listen,
    end: async () => {
      if (server.listening) await gone()
      rmSync(files, { recursive: true, force: true })
    },
  }
}
