// A music server with three songs that speaks as much of the Subsonic API as Aurora asks for.
// It listens on this machine only, and its sound is the test tones.
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { createServer } from "node:http"
import { join } from "node:path"

const COVER = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGO4Y6z3HwAFNgJQeW2b1QAAAABJRU5ErkJggg==", "base64")

export async function fakeSubsonic({ audioDir, user = "demo", password = "right horse" }) {
  const state = { password, files: ["len_20s.flac", "len_45s.flac", "tone.mp3"], cut: 0 }
  const songs = () => state.files.map((file, i) => ({
    id: `s${i + 1}`, title: `Server song ${i + 1}`, artist: "Server Artist", album: "Server Album",
    duration: file === "len_20s.flac" ? 20 : file === "len_45s.flac" ? 45 : 5,
    suffix: file.split(".").pop(), coverArt: "al-1", isDir: false,
  }))

  const reply = (res, body) => {
    res.writeHead(200, { "Content-Type": "application/json" })
    res.end(JSON.stringify({ "subsonic-response": { status: "ok", version: "1.16.1", type: "navidrome", openSubsonic: true, ...body } }))
  }
  const refuse = (res, code) => reply(res, { status: "failed", error: { code, message: "refused" } })

  const stream = (req, res, file) => {
    const bytes = readFileSync(join(audioDir, file))
    const type = file.endsWith(".mp3") ? "audio/mpeg" : "audio/flac"
    const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? "")
    const from = range ? Number(range[1]) : 0
    const to = range?.[2] ? Math.min(Number(range[2]), bytes.length - 1) : bytes.length - 1
    res.writeHead(range ? 206 : 200, {
      "Content-Type": type, "Accept-Ranges": "bytes", "Content-Length": to - from + 1,
      ...(range ? { "Content-Range": `bytes ${from}-${to}/${bytes.length}` } : {}),
    })
    if (!state.cut) return res.end(bytes.subarray(from, to + 1))
    // the network goes with a third of it sent, and comes back a little later
    const down = state.cut
    state.cut = 0
    res.write(bytes.subarray(from, from + Math.floor((to - from) / 3)), () => setTimeout(async () => {
      await gone()
      setTimeout(() => listen(port), down)
    }, 500))
  }

  const server = createServer((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1")
    const what = url.pathname.replace(/^\/rest\//, "")
    const q = url.searchParams
    const token = createHash("md5").update(state.password + q.get("s")).digest("hex")
    if (q.get("u") !== user || q.get("t") !== token) return refuse(res, 40)
    if (what === "ping") return reply(res, {})
    if (what === "search3") {
      const from = Number(q.get("songOffset"))
      return reply(res, { searchResult3: { song: songs().slice(from, from + Number(q.get("songCount"))) } })
    }
    if (what === "getCoverArt") {
      res.writeHead(200, { "Content-Type": "image/png" })
      return res.end(COVER)
    }
    if (what === "stream") {
      const file = state.files[Number(q.get("id")?.slice(1)) - 1]
      return file ? stream(req, res, file) : refuse(res, 70)
    }
    refuse(res, 70)
  })

  const listen = (port) => new Promise((done) => server.listen(port, "127.0.0.1", done))
  const gone = () => new Promise((done) => { server.close(done); server.closeAllConnections() })
  await listen(0)
  const { port } = server.address()

  return {
    url: `http://127.0.0.1:${port}`,
    user,
    add: (file) => state.files.push(file),
    changePassword: (next) => { state.password = next },
    /** The next audio breaks off a third of the way, and nothing answers for `downMs`. */
    cutNext: (downMs) => { state.cut = downMs },
    /** Nothing answers at the address until `back`. */
    gone,
    back: () => listen(port),
  }
}
