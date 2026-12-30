/* Runs the model for Indian languages beside the window. Its engine is ONNX Runtime: the script comes with Aurora, the
   WebAssembly with the model's files. */
import { Tokenizer } from "@huggingface/tokenizers"
import * as ort from "onnxruntime-web/wasm"
import glue from "onnxruntime-web/ort-wasm-simd-threaded.mjs?url"
import type { Answer, Order } from "./engine"
import { modelText, tidy, type IndicLanguage } from "./indic"

/** Signs both word lists have in the same places. */
const PAD = 1
const END = 2
const UNKNOWN = 3
/** How many words the model knows of each side; the lists name a few more. */
const WORDS_IN = 122_706
const WORDS_OUT = 32_296
/** The most the model reads of a line. */
const LONGEST = 256
const LAYERS = 18
const HEADS = 8
const HEAD_SIZE = 64

const MARKS = { bos_token: "<s>", eos_token: "</s>", pad_token: "<pad>", unk_token: "<unk>", clean_up_tokenization_spaces: true }

let wordsIn: Tokenizer
let wordsOut: Tokenizer
let encoder: ort.InferenceSession
let cross: ort.InferenceSession
let decoder: ort.InferenceSession
/** A graph that waits for its data. */
let graph: ArrayBuffer | undefined

const words = (file: ArrayBuffer) => new Tokenizer(JSON.parse(new TextDecoder().decode(file)), MARKS)

function session(model: ArrayBuffer, path?: string, data?: ArrayBuffer) {
  const externalData = path && data ? [{ path, data: new Uint8Array(data) }] : undefined
  return ort.InferenceSession.create(new Uint8Array(model), { executionProviders: ["wasm"], ...(externalData && { externalData }) })
}

/** One file after the other, in the order of `INDIC_KINDS`. None is held longer than it takes to read it. */
async function take(kind: string, file: ArrayBuffer) {
  switch (kind) {
    case "engine":
      ort.env.wasm.numThreads = 1
      ort.env.wasm.proxy = false
      ort.env.wasm.wasmPaths = { mjs: glue }
      ort.env.wasm.wasmBinary = file
      return
    case "words-in":
      wordsIn = words(file)
      return
    case "words-out":
      wordsOut = words(file)
      return
    case "encoder":
    case "decoder":
      graph = file
      return
    case "encoder-data":
      encoder = await session(graph!, "encoder.onnx.data", file)
      // the engine runs now and needs its file no more
      ort.env.wasm.wasmBinary = undefined
      break
    case "cross":
      cross = await session(file)
      return
    case "decoder-data":
      decoder = await session(graph!, "past.onnx.data", file)
      break
    default:
      throw new Error(`${kind} is not a file of this model`)
  }
  graph = undefined
}

const whole = (rows: number[][]) => new ort.Tensor("int64", BigInt64Array.from(rows.flat(), BigInt), [rows.length, rows[0].length])

const short = (ids: number[]) => (ids.length > LONGEST ? [...ids.slice(0, LONGEST - 1), END] : ids)

/** The best next word for each line. */
function best({ data, dims }: ort.Tensor): number[] {
  const [lines, , known] = dims
  const scores = data as Float32Array
  return Array.from({ length: lines }, (_, line) => {
    const from = line * known
    let top = from
    for (let i = from + 1; i < from + known; i++) if (scores[i] > scores[top]) top = i
    return top - from
  })
}

/** The lines of a verse at once, each on its own: as many come back as went in. */
async function translate(lines: string[], from: IndicLanguage): Promise<string[]> {
  const ids = lines.map((line) =>
    short(wordsIn.encode(modelText(line, from)).ids).map((id) => (id < WORDS_IN ? id : UNKNOWN)))
  const wide = Math.max(...ids.map((row) => row.length))
  const fill = (row: number[], sign: number) => Array<number>(wide - row.length).fill(sign)
  const attention_mask = whole(ids.map((row) => [...fill(row, 0), ...row.map(() => 1)]))
  const { last_hidden_state } = await encoder.run({ input_ids: whole(ids.map((row) => [...fill(row, PAD), ...row])), attention_mask })

  const held: Record<string, ort.Tensor> = {}
  const hold = (got: ort.InferenceSession.OnnxValueMapType) => {
    for (const [name, value] of Object.entries(got))
      if (name !== "logits") held[name.replace("present", "past_key_values")] = value as ort.Tensor
  }
  hold(await cross.run({ encoder_hidden_states: last_hidden_state }))
  for (let layer = 0; layer < LAYERS; layer++)
    for (const part of ["key", "value"])
      held[`past_key_values.${layer}.decoder.${part}`] = new ort.Tensor("float32", new Float32Array(0), [lines.length, HEADS, 0, HEAD_SIZE])

  const said = lines.map((): number[] => [])
  const done = lines.map(() => false)
  let next = lines.map(() => END)
  // a line that goes on for longer goes round in circles
  const most = Math.min(LONGEST, 20 + 2 * wide)
  for (let step = 0; step < most && done.includes(false); step++) {
    const got = await decoder.run({ input_ids: whole(next.map((id) => [id])), encoder_attention_mask: attention_mask, ...held })
    hold(got)
    next = best(got.logits as ort.Tensor).map((id, line) => {
      if (done[line]) return PAD
      if (id === END) done[line] = true
      else said[line].push(id < WORDS_OUT ? id : UNKNOWN)
      return id
    })
  }
  return said.map((line, i) => tidy(done[i] ? wordsOut.decode(line, { skip_special_tokens: true }) : ""))
}

self.onmessage = async ({ data }: MessageEvent<Order>) => {
  const answer = (what: Answer) => self.postMessage(what)
  try {
    if (data.do === "take") {
      await take(data.kind, data.file)
      answer({ text: "" })
    } else if (data.do === "translate") {
      answer({ text: (await translate(data.text.split("\n"), data.from!)).join("\n") })
    }
  } catch (e) {
    answer({ wrong: String(e) })
  }
}
