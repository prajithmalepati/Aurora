/* Runs Mozilla's translation engine beside the window. Its file is a plain script, so this is a classic worker: it may
   have no import and no export. */
type Order = import("./engine").Order
type Answer = import("./engine").Answer

interface List { push_back(item: unknown): void; delete(): void }
interface Bergamot {
  AlignedMemory: new (size: number, alignment: number) => { getByteArrayView(): Uint8Array }
  AlignedMemoryList: new () => List
  VectorString: new () => List
  VectorResponseOptions: new () => List
  BlockingService: new (config: { cacheSize: number }) => {
    translate(model: unknown, texts: List, options: List): { get(i: number): { getTranslatedText(): string }; delete(): void }
  }
  TranslationModel: new (
    from: string, to: string, config: string, model: unknown, lex: unknown, vocabs: List, quality: null,
  ) => unknown
}

declare function importScripts(...urls: string[]): void
declare function loadBergamot(module: Record<string, unknown>): Bergamot

/** As Firefox sets it. */
const CONFIG = `beam-size: 1
normalize: 1.0
word-penalty: 0
max-length-break: 128
mini-batch-words: 1024
workspace: 128
max-length-factor: 2.0
skip-cost: true
cpu-threads: 0
quiet: true
quiet-translation: true
gemm-precision: int8shiftAlphaAll
alignment: soft
`

let translate: ((text: string) => string) | undefined

const start = (wasmBinary: ArrayBuffer) =>
  new Promise<Bergamot>((resolve, reject) => {
    importScripts("/translator/bergamot-translator.js")
    const engine = loadBergamot({
      INITIAL_MEMORY: 41943040,
      print: () => {},
      printErr: () => {},
      onAbort: (why: unknown) => reject(new Error(String(why))),
      // it calls this while `engine` is still being set
      onRuntimeInitialized: () => void Promise.resolve().then(() => resolve(engine)),
      wasmBinary,
    })
  })

async function load({ from, engine, files }: Extract<Order, { do: "load" }>) {
  const bergamot = await start(engine)
  const held = (bytes: ArrayBuffer, alignment: number) => {
    const memory = new bergamot.AlignedMemory(bytes.byteLength, alignment)
    memory.getByteArrayView().set(new Uint8Array(bytes))
    return memory
  }
  const vocabs = new bergamot.AlignedMemoryList()
  for (const kind of ["vocab", "srcvocab", "trgvocab"]) if (files[kind]) vocabs.push_back(held(files[kind], 64))
  const model = new bergamot.TranslationModel(from, "en", CONFIG, held(files.model, 256), held(files.lex, 64), vocabs, null)
  const service = new bergamot.BlockingService({ cacheSize: 0 })
  translate = (text) => {
    const texts = new bergamot.VectorString()
    const options = new bergamot.VectorResponseOptions()
    texts.push_back(text)
    options.push_back({ qualityScores: false, alignment: true, html: false })
    const answers = service.translate(model, texts, options)
    const answer = answers.get(0).getTranslatedText()
    for (const used of [texts, options, answers]) used.delete()
    return answer
  }
}

self.onmessage = async ({ data }: MessageEvent<Order>) => {
  const answer = (said: Answer) => self.postMessage(said)
  try {
    if (data.do === "load") {
      await load(data)
      answer({ text: "" })
    } else if (data.do === "translate") answer({ text: translate!(data.text) })
  } catch (e) {
    answer({ wrong: String(e) })
  }
}
