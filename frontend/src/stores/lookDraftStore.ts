/* Draft: the scene's own settings, until the ones made with the scene take their place. Only the brightness is wired. */
import { create } from "zustand"

export type Pulse = "off" | "soft" | "strong"

export const LOOK_DEFAULTS = { brightness: 100, pulse: "soft" as Pulse, coversMove: true, coversOnGround: true, dimAlone: true }
type Look = typeof LOOK_DEFAULTS

const KEY = "aurora-look-draft"

function saved(): Partial<Look> {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<Look>
  } catch {
    return {}
  }
}

export const useLookDraft = create<Look & { change: (next: Partial<Look>) => void }>((set, get) => ({
  ...LOOK_DEFAULTS,
  ...saved(),
  change: (next) => {
    set(next)
    const { brightness, pulse, coversMove, coversOnGround, dimAlone } = get()
    localStorage.setItem(KEY, JSON.stringify({ brightness, pulse, coversMove, coversOnGround, dimAlone }))
  },
}))
