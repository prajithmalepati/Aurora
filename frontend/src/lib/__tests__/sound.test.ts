import { expect, it } from "vitest"
import { soundWords, type Sound } from "../sound"

const sound = (more: Partial<Sound>): Sound => ({ verdict: "whole", edge_hz: null, sample_rate: 44_100, used_bits: 16, rows: 256, picture: "", ...more })

it("names what a cut file was made from, and never as a fact", () => {
  const cut = (edge_hz: number) => soundWords(sound({ verdict: "cut", edge_hz }), "FLAC", 16)
  expect(cut(16_550).says).toBe("Probably not real lossless")
  expect(cut(16_550).because).toMatch(/^The sound stops at 16\.6 kHz, as in an MP3 of 128 kbps\. Saving that as FLAC/)
  expect(cut(18_750).because).toContain("192 kbps")
  expect(cut(19_400).because).toContain("256 kbps")
  expect(cut(20_100).because).toContain("20.1 kHz, as in an MP3 of 320 kbps or a song from YouTube")
})

it("says when a file is larger than its sound", () => {
  const raised = soundWords(sound({ verdict: "raised", edge_hz: 22_000, sample_rate: 96_000 }), "FLAC", 24)
  expect(raised.because).toBe("Nothing is above 22 kHz, where a CD ends. This file has room up to 48 kHz. It has room for 24 bits and uses 16.")
  expect(soundWords(sound({}), "FLAC", 16).because).not.toContain("bits")
})
