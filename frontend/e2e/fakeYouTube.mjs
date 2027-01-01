// A small YouTube: the songs a stand-in for yt-dlp knows (rust/server/examples/stand_in_yt_dlp.rs) with their covers and
// sound. AURORA_E2E_YTDLP is the folder the stand-in lies in; what it knows and how it behaves are files beside it.
import { execFileSync } from "node:child_process"
import { copyFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"

/** Title, channel, seconds, and whether YouTube has checked the channel. */
const SONGS = [
  ["Slow Harbour", "Marlo Finch - Topic", 45], ["Ines & the Tide - Paper Lanterns Tide", "Ines & the Tide", 20, true],
  ["Night Bus Home", "Koba Tide - Topic", 5], ["Salt on the Window", "Tessa Tide - Topic", 5],
  ["Copper Sky Tide", "The Low Lamps", 45, true], ["Second Floor", "Tide Parade - Topic", 20],
  ["Rain Check Tide", "Oro Lind", 45, true], ["Glasshouse", "Mina Tide - Topic", 45],
  ["Seven Quiet Rooms with a Very Long Name That Does Not Fit Its Line on Any Window", "A Maker of the Tide with Quite a Long Name - Topic", 45],
  ["Undertow", "Marlo Finch - Topic", 45], ["Somebody hums the tide in a kitchen", "Fen Harker", 45],
  ["One Hour of Tide", "Fen Harker", 3600],
  ["Low Lantern Full Video Song | Salt Harbor | Ines", "Harbor Music", 45, true],
]
/** A low beat twice a second, louder in the second half, over a quiet tone and a hiss that makes it 16 KB a second. */
const BEAT = (seconds) => `aevalsrc='sin(377*t)*lt(mod(t,0.5),0.15)*if(lt(t,${seconds / 2}),0.35,0.7)+0.08*sin(${2000 + seconds * 30}*t)+0.02*(random(0)-0.5)':d=${seconds}:s=44100`
const id = (at) => `song0000${String(at).padStart(3, "0")}`

export async function fakeYouTube(port) {
  const folder = process.env.AURORA_E2E_YTDLP
  const program = join(folder, readdirSync(folder).find((name) => name.startsWith("stand_in")))
  const files = mkdtempSync(join(tmpdir(), "aurora-e2e-youtube-"))
  const make = (...options) => execFileSync("ffmpeg", ["-loglevel", "error", "-y", ...options])
  for (const seconds of [5, 20, 45]) {
    make("-f", "lavfi", "-i", BEAT(seconds), "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart", join(files, `${seconds}.m4a`))
    make("-f", "lavfi", "-i", BEAT(seconds), "-c:a", "libopus", "-b:a", "128k", "-vbr", "off", "-cues_to_front", "1", join(files, `${seconds}.webm`))
  }
  SONGS.forEach((_, i) => make("-f", "lavfi", "-i", `gradients=s=720x404:seed=${i * 7 + 3}:n=3`, "-frames:v", "1", join(files, `${i}.jpg`)))

  /** `delay`: ms before the sound begins to come. How many bytes of it come in a second, 0 for all at once: `whole` when
   *  a request names no end, `rate` for any. */
  const state = { cut: false, ended: new Set(), heard: [], delay: 0, whole: 0, rate: 0 }
  const here = `http://127.0.0.1:${port}`
  const write = (name, text) => writeFileSync(join(folder, name), text)
  const tell = (gone = []) => write("songs.json", JSON.stringify(SONGS.map(([title, channel, duration, checked = null], i) => ({
    id: id(i), title, channel, duration, channel_is_verified: checked, live_status: null,
    thumbnails: [{ url: `${here}/cover/${i}.jpg`, width: 720 }], url: gone.includes(i) ? null : `${here}/file/${i}`, opus: `${here}/opus/${i}`,
  }))))

  const server = createServer(async (req, res) => {
    const [, what, name] = req.url.split("/")
    if (what === "cover") {
      res.writeHead(200, { "Content-Type": "image/jpeg" })
      return res.end(readFileSync(join(files, name)))
    }
    state.heard.push(Number(name))
    if (state.ended.delete(Number(name))) return res.writeHead(403).end()
    if (state.delay) await new Promise((done) => setTimeout(done, state.delay))
    const bytes = readFileSync(join(files, `${SONGS[name][2]}.${what === "opus" ? "webm" : "m4a"}`))
    const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? "")
    const from = range ? Number(range[1]) : 0
    const to = range?.[2] ? Math.min(Number(range[2]), bytes.length - 1) : bytes.length - 1
    res.writeHead(range ? 206 : 200, {
      "Content-Type": what === "opus" ? "audio/webm" : "audio/mp4", "Accept-Ranges": "bytes", "Content-Length": to - from + 1, "Last-Modified": "Mon, 06 Jan 2025 10:00:00 GMT",
      ...(range ? { "Content-Range": `bytes ${from}-${to}/${bytes.length}` } : {}),
    })
    if (!state.cut) {
      let at = from
      for (let rate; (rate = state.rate || (range?.[2] ? 0 : state.whole)) && at <= to && !res.destroyed; at += Math.ceil(rate / 10)) {
        res.write(bytes.subarray(at, Math.min(at + Math.ceil(rate / 10), to + 1)))
        await new Promise((done) => setTimeout(done, 100))
      }
      return res.end(bytes.subarray(at, to + 1))
    }
    state.cut = false
    res.write(bytes.subarray(from, from + Math.floor((to - from) / 3)), () => setTimeout(() => res.destroy(), 300))
  })
  await new Promise((done, fail) => server.once("error", fail).listen(port, "127.0.0.1", done))
  tell()
  write("mode", "")
  write("asked", "")
  return {
    state,
    /** `offline`, `old`, `refused`, `slow`, or nothing for one that works. */
    mode: (mode) => write("mode", mode),
    /** These songs are found, but have no sound any more. */
    gone: tell,
    /** What yt-dlp was asked for, one after the other. */
    asked: () => readFileSync(join(folder, "asked"), "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line).args.at(-1)),
    /** Takes it away; {@link end} or the stand-in for winget brings it back. */
    remove: () => rmSync(program),
    installed: (yes) => (yes ? renameSync(join(folder, "away"), program) : renameSync(program, join(folder, "away"))),
    id,
    end: async () => {
      await new Promise((done) => { server.close(done); server.closeAllConnections() })
      if (existsSync(join(folder, "away"))) renameSync(join(folder, "away"), program)
      if (!existsSync(program)) copyFileSync(process.env.AURORA_WINGET, program)
      rmSync(files, { recursive: true, force: true })
    },
  }
}
