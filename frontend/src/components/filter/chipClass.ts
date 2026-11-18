import type { ChipState } from "@/lib/chipState"

/** Dual-coded chip state: include = accent tint, exclude = danger tint + line-through. */
export function chipClassName(state: ChipState): string {
  switch (state) {
    case "included":
      return "text-[var(--aurora-accent-interactive)] bg-[var(--aurora-accent-interactive)]/10 border-[var(--aurora-accent-interactive)]/30"
    case "excluded":
      return "text-[var(--aurora-danger)] line-through border-[var(--aurora-danger)]/25 bg-transparent"
    case "neutral":
    default:
      return "text-[var(--aurora-text-secondary)] hover:text-[var(--aurora-text)]"
  }
}
