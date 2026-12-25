import { BASE_URL, getAuroraToken } from "@/lib/api"
import type { TranslatorId } from "@/lib/lyricsLanguage"

export type Order =
  | { do: "load"; from: string; engine: ArrayBuffer; files: Record<string, ArrayBuffer> }
  | { do: "translate"; text: string }
export type Answer = { text: string } | { wrong: string }

/** The worker holds 200 to 450 MB. After the last song that needed it, it is kept this long for the next one. */
export const IDLE_MS = 60_000

const KINDS = ["model", "lex", "vocab"]
const FILES: Partial<Record<TranslatorId, string[]>> = { "zh-Hant": ["model", "lex", "srcvocab", "trgvocab"] }

async function bytes(path: string): Promise<ArrayBuffer> {
  const token = getAuroraToken()
  const answer = await fetch(`${BASE_URL()}/translator/${path}`, { headers: token ? { "X-Aurora-Token": token } : {} })
  if (!answer.ok) throw new Error(`${path}: ${answer.status}`)
  return answer.arrayBuffer()
}

async function order(id: TranslatorId): Promise<Extract<Order, { do: "load" }>> {
  const kinds = FILES[id] ?? KINDS
  const [engine, ...files] = await Promise.all([bytes("engine"), ...kinds.map((kind) => bytes(`${id}/files/${kind}`))])
  return { do: "load", from: id.split("-")[0], engine, files: Object.fromEntries(kinds.map((kind, i) => [kind, files[i]])) }
}

const start = (): Worker => new Worker(new URL("./worker.ts", import.meta.url), { name: "translator" })

/** One worker with one language in it. It is asked one thing at a time. */
class Running {
  readonly id: TranslatorId
  readonly loaded: Promise<unknown>
  private worker: Worker
  private last: Promise<unknown> = Promise.resolve()
  private fail: (why: Error) => void = () => {}
  over = false
  /** songs it is working on */
  songs = 0

  constructor(id: TranslatorId) {
    this.id = id
    this.worker = start()
    this.loaded = order(id).then((o) => this.ask(o, [o.engine, ...Object.values(o.files)]))
  }

  ask(what: Order, give: Transferable[] = []): Promise<string> {
    const answer = this.last.then(() => new Promise<string>((resolve, reject) => {
      if (this.over) return reject(new Error("stopped"))
      this.fail = reject
      this.worker.onmessage = ({ data }: MessageEvent<Answer>) => ("text" in data ? resolve(data.text) : reject(new Error(data.wrong)))
      this.worker.onerror = (e) => reject(new Error(e.message))
      this.worker.postMessage(what, give)
    }))
    this.last = answer.catch(() => {})
    return answer
  }

  end() {
    this.over = true
    this.worker.terminate()
    this.fail(new Error("stopped"))
  }
}

let running: Running | null = null
let idle: ReturnType<typeof setTimeout> | undefined

/** Ends the worker, and with it all it holds. */
export function stopEngine() {
  clearTimeout(idle)
  running?.end()
  running = null
}

/** The language the worker holds, while there is one. */
export const engineHolds = () => running?.id ?? null

/** Translates one text after the other for as long as `next` gives one. */
export async function translateAll(id: TranslatorId, next: () => string | undefined, done: (answer: string) => void): Promise<void> {
  clearTimeout(idle)
  if (running?.id !== id) {
    stopEngine()
    running = new Running(id)
  }
  const mine = running!
  mine.songs++
  try {
    await mine.loaded
    for (let text = next(); text !== undefined; text = next()) done(await mine.ask({ do: "translate", text }))
  } catch (e) {
    // what failed once is started anew the next time
    if (running === mine) stopEngine()
    throw e
  } finally {
    mine.songs--
  }
  if (running === mine && mine.songs === 0) idle = setTimeout(stopEngine, IDLE_MS)
}
