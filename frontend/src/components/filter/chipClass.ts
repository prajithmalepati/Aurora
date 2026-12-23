import type { ChipState } from "@/lib/chipState"

/** Dual-coded chip state: include = accent fill, exclude = struck through. */
export function chipClassName(state: ChipState): string {
  switch (state) {
    case "included":
      return "!bg-[var(--night-lit)] !text-[var(--on-lit)]"
    case "excluded":
      return "line-through !text-[var(--text-2)]"
    case "neutral":
    default:
      return ""
  }
}
