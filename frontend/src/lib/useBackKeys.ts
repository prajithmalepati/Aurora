import { useEffect } from "react"
import { OVER, SIDE_PANEL, TICKS } from "@/lib/openLayers"
import { useStage } from "@/night/stage"

/** Escape and Alt+Left go back, where nothing else is open to take them. */
export function useBackKeys(onBack: () => void) {
  // eslint-disable-next-line aurora/no-new-effect -- listens to the window
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const back = e.key === "Escape" || (e.altKey && e.key === "ArrowLeft")
      if (!back || useStage.getState().lifted) return
      // a dialog, a menu, a panel, rows being ticked or songs being dragged have it first
      if (document.querySelector(`${OVER}, ${TICKS}, ${SIDE_PANEL}, [data-song-drag]`)) return
      // and so has a box being typed into
      if ((e.target as HTMLElement).closest?.("input, textarea")) return
      e.preventDefault()
      onBack()
    }
    // before the others: what they close on this press still counts as open
    window.addEventListener("keydown", onKey, true)
    return () => window.removeEventListener("keydown", onKey, true)
  }, [onBack])
}
