import { it, expect } from "vitest"
import { buildIndex } from "../index"
import { emptyState, runMix, setPick } from "../model"
import { generated } from "./library"

it("answers a click over 20 000 songs with three filters on", () => {
  const data = generated(20000)
  const built = performance.now()
  const index = buildIndex(data)
  const build = performance.now() - built
  let state = setPick(emptyState(), "genre:rock", 1)
  state = setPick(state, "era:1990s", 1)
  state = setPick(state, "length:short", -1)
  const times = Array.from({ length: 50 }, () => {
    const started = performance.now()
    runMix(index, state)
    return performance.now() - started
  }).sort((a, b) => a - b)
  const median = (times[24] + times[25]) / 2
  const { count } = runMix(index, state)
  console.log(`mix over 20000 songs: median ${median.toFixed(2)} ms, ${count} matches, index built in ${build.toFixed(0)} ms`)
  expect(count).toBeGreaterThan(0)
  expect(median).toBeLessThan(40)
})
