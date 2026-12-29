// hear.mjs <recording.wav>: which test tones are heard when, how loud, and where nothing is.
import { readFileSync } from "node:fs"

const TONES = [330, 440, 587, 784, 1047]
const STEP = 0.01

const wav = readFileSync(process.argv[2])
let at = 12
let channels = 2
let rate = 44100
let data
while (at + 8 <= wav.length) {
  const id = wav.toString("ascii", at, at + 4)
  const size = wav.readUInt32LE(at + 4)
  if (id === "fmt ") {
    channels = wav.readUInt16LE(at + 10)
    rate = wav.readUInt32LE(at + 12)
  }
  if (id === "data") {
    // a recorder that was killed leaves the size at zero
    data = wav.subarray(at + 8, size ? at + 8 + size : wav.length)
    break
  }
  at += 8 + size + (size % 2)
}
const frame = 2 * channels
const n = Math.round(rate * STEP)

/** Amplitude (0..1) of one pitch in one window. */
function loud(start, frequency) {
  const k = 2 * Math.cos((2 * Math.PI * frequency) / rate)
  let a = 0
  let b = 0
  for (let i = 0; i < n; i++) [a, b] = [data.readInt16LE(start + i * frame) / 32768 + k * a - b, a]
  return (2 * Math.sqrt(Math.max(0, a * a + b * b - k * a * b))) / n
}

const db = (x) => (20 * Math.log10(x)).toFixed(1)
const parts = []
for (let w = 0; (w + 1) * n * frame <= data.length; w++) {
  const amps = TONES.map((f) => loud(w * n * frame, f))
  const heard = TONES.filter((_, i) => amps[i] > 0.0015).join("+") || "-"
  const last = parts.at(-1)
  if (last?.heard === heard) {
    last.windows++
    amps.forEach((a, i) => (last.sum[i] += a))
  } else parts.push({ heard, at: w * STEP, windows: 1, sum: amps })
}
console.log(`rate ${rate}, ${channels} channels, ${((data.length / frame) / rate).toFixed(1)} s recorded`)
for (const p of parts) {
  const levels = TONES.flatMap((f, i) => (p.heard.split("+").includes(String(f)) ? [`${f}Hz ${db(p.sum[i] / p.windows)}dB`] : []))
  console.log(`${p.at.toFixed(2).padStart(8)}  ${(p.windows * STEP).toFixed(2).padStart(7)} s  ${levels.join("  ") || "silence"}`)
}
