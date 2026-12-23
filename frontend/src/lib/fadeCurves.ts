import type { CrossfadeCurve } from "@/stores/settingsStore"

/** Volume of the song that ends and of the one that starts, `t` from 0 to 1 through the fade. The player uses the same. */
export function fadeAt(curve: CrossfadeCurve, t: number): [number, number] {
  if (t <= 0) return [1, curve === "overlap" ? 1 : 0]
  if (t >= 1) return [0, 1]
  if (curve === "equalpower") return [Math.cos((t * Math.PI) / 2), Math.sin((t * Math.PI) / 2)]
  if (curve === "overlap") return [1, 1]
  if (curve === "lagged") return [1 - t, t < 0.5 ? 0 : (t - 0.5) * 2]
  return [1 - t, t]
}

/** A fade takes at most half of either song: a short one is heard, not skipped. `lengths` in seconds, null when not known. */
export function fadeThatFits(seconds: number, ...lengths: (number | null)[]): number {
  return Math.min(seconds, ...lengths.filter((l): l is number => l !== null && l > 0).map((l) => l / 2))
}

export const CURVES: { value: CrossfadeCurve; name: string; line: string }[] = [
  { value: "equalpower", name: "Even", line: "The sound stays equally loud all the way through." },
  { value: "linear", name: "Straight", line: "Both fade at the same speed, a little quieter in the middle." },
  { value: "overlap", name: "Overlap", line: "Both play in full, then the old song stops." },
  { value: "lagged", name: "Late", line: "The old song fades first, the new one joins halfway." },
]
