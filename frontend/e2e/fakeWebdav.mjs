// Cloud storage as far as Aurora asks: WebDAV listings, files with ranges, one refusal to wait for,
// and a file passed on to a second port, as debrid services do. It listens on this machine only.
import { createServer } from "node:http"

const COVER = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGO4Y6z3HwAFNgJQeW2b1QAAAABJRU5ErkJggg==", "base64")

/** A tone of `seconds` whose tags are a RIFF `INFO` list at the end. */
function wav({ title, artist, seconds }) {
  const chunk = (id, data) => {
    const size = Buffer.alloc(4)
    size.writeUInt32LE(data.length)
    return Buffer.concat([Buffer.from(id), size, data, Buffer.alloc(data.length % 2)])
  }
  const rate = 8000
  const format = Buffer.alloc(16)
  ;[[0, 1], [2, 1], [12, 2], [14, 16]].forEach(([at, v]) => format.writeUInt16LE(v, at))
  format.writeUInt32LE(rate, 4)
  format.writeUInt32LE(rate * 2, 8)
  const sound = Buffer.alloc(rate * 2 * seconds)
  for (let i = 0; i < rate * seconds; i++) sound.writeInt16LE(Math.round(Math.sin(i / 3) * 2000), i * 2)
  const info = Buffer.concat([Buffer.from("INFO"), chunk("INAM", Buffer.from(`${title}\0`)), chunk("IART", Buffer.from(`${artist}\0`))])
  return chunk("RIFF", Buffer.concat([Buffer.from("WAVE"), chunk("fmt ", format), chunk("data", sound), chunk("LIST", info)]))
}

const listen = (server) => new Promise((done) => server.listen(0, "127.0.0.1", () => done(`http://127.0.0.1:${server.address().port}`)))

export async function fakeWebdav({ user = "demo", password = "right horse" } = {}) {
  const state = { password, busy: 1, passedOn: 0, loginLeaked: 0 }
  const album = "/dav/Music/Cloud%20Artist/Cloud%20Album/"
  const files = new Map([
    [`${album}01%20-%20first%20%231.wav`, wav({ title: "Cloud song 1", artist: "Cloud Artist", seconds: 20 })],
    [`${album}02%20-%20second.wav`, wav({ title: "Cloud song 2", artist: "Cloud Artist", seconds: 45 })],
    [`${album}cover.png`, COVER],
    ["/dav/Films/notes.txt", Buffer.from("no song")],
  ])
  /** Every file and the folders above it. */
  const paths = () => {
    const all = new Set(["/dav/"])
    for (const file of files.keys()) {
      for (let at = file.indexOf("/", 1); at !== -1; at = file.indexOf("/", at + 1)) all.add(file.slice(0, at + 1))
      all.add(file)
    }
    return [...all]
  }

  const send = (req, res, bytes) => {
    const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? "")
    const from = range ? Number(range[1]) : 0
    const to = range?.[2] ? Math.min(Number(range[2]), bytes.length - 1) : bytes.length - 1
    res.writeHead(range ? 206 : 200, {
      // as services that keep any file do
      "Content-Type": "application/octet-stream", "Accept-Ranges": "bytes", "Content-Length": to - from + 1,
      ...(range ? { "Content-Range": `bytes ${from}-${to}/${bytes.length}` } : {}),
    })
    res.end(bytes.subarray(from, to + 1))
  }

  const second = createServer((req, res) => {
    if (req.headers.authorization) state.loginLeaked++
    const bytes = files.get(new URL(req.url, "http://127.0.0.1").searchParams.get("path"))
    if (!bytes) return res.writeHead(404).end()
    state.passedOn++
    send(req, res, bytes)
  })
  const elsewhere = await listen(second)

  const listing = (at) => {
    const inside = paths().filter((p) => p === at || (p.startsWith(at) && !p.slice(at.length).replace(/\/$/, "").includes("/")))
    const responses = inside.map((path) => {
      const bytes = files.get(path)
      return `<d:response><d:href>${path}</d:href><d:propstat><d:prop><d:resourcetype>${bytes ? "" : "<d:collection/>"}</d:resourcetype>`
        + `<d:getcontentlength>${bytes?.length ?? 0}</d:getcontentlength><d:getetag>"${bytes?.length ?? 0}"</d:getetag>`
        + `</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`
    })
    return `<?xml version="1.0" encoding="utf-8"?><d:multistatus xmlns:d="DAV:">${responses.join("")}</d:multistatus>`
  }

  const server = createServer((req, res) => {
    const at = new URL(req.url, "http://127.0.0.1").pathname
    if (req.headers.authorization !== `Basic ${Buffer.from(`${user}:${state.password}`).toString("base64")}`) {
      return res.writeHead(401, { "WWW-Authenticate": "Basic" }).end()
    }
    if (req.method === "PROPFIND") {
      if (state.busy-- > 0) return res.writeHead(429, { "Retry-After": "1" }).end()
      if (!paths().includes(at)) return res.writeHead(404).end()
      res.writeHead(207, { "Content-Type": "application/xml" })
      return res.end(listing(at))
    }
    const bytes = files.get(at)
    if (!bytes) return res.writeHead(404).end()
    if (at.endsWith("second.wav")) {
      return res.writeHead(302, { Location: `${elsewhere}/get?path=${encodeURIComponent(at)}` }).end()
    }
    send(req, res, bytes)
  })
  const url = `${await listen(server)}/dav`

  const close = (s) => new Promise((done) => { s.close(done); s.closeAllConnections() })
  return {
    url,
    user,
    state,
    changePassword: (next) => { state.password = next },
    close: () => Promise.all([close(server), close(second)]),
  }
}
