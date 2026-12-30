/* The equalizer's bands and ready-made shapes. The filters themselves are in the Rust engine. */

export const BANDS = ["31", "62", "125", "250", "500", "1k", "2k", "4k", "8k", "16k"] as const
export const MAX_GAIN = 12
export const FLAT: readonly number[] = BANDS.map(() => 0)

export const PRESETS: readonly { name: string; gains: readonly number[] }[] = [
  { name: "Flat", gains: FLAT },
  { name: "More bass", gains: [6, 5, 4, 2, 0, 0, 0, 0, 0, 0] },
  { name: "Clearer voices", gains: [-3, -2, -1, 0, 1, 3, 4, 3, 1, 0] },
  { name: "Softer highs", gains: [0, 0, 0, 0, 0, 0, -1, -3, -5, -6] },
]

export interface Equalizer {
  on: boolean
  /** decibels, one for each of `BANDS` */
  gains: readonly number[]
}

export const sameGains = (a: readonly number[], b: readonly number[]) => a.every((gain, i) => gain === b[i])

/** What was stored, or anything else, as a setting that can be used. */
export function toEqualizer(raw: unknown): Equalizer {
  const { on, gains } = (raw ?? {}) as { on?: unknown; gains?: unknown }
  const usable = Array.isArray(gains) && gains.length === BANDS.length && gains.every((g) => Number.isFinite(g))
  return {
    on: on === true,
    gains: usable ? gains.map((g: number) => Math.max(-MAX_GAIN, Math.min(MAX_GAIN, g))) : FLAT,
  }
}
