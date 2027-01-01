/* Slowly from painting to painting, and at once to one that is pressed. */
import { prefersStill } from "@/lib/prefersStill"
import { stage } from "@/night/appStage"
import type { SceneFrame } from "@/night/scene"

/** ms a painting stays in front */
const REST = 6500
/** while somebody writes or reads, nothing turns by itself */
const BUSY = "#first-words:not(:placeholder-shown), [role=dialog]"

export interface Stroll {
  /** to the painting that stands at this place of the window */
  turnTo: (x: number, y: number) => void
  stop: () => void
}

export function stroll(at: number, onTurn: (to: number) => void): Stroll {
  let timer = 0
  let spots: SceneFrame["shelf"] = []
  const offFrame = stage.onFrame(({ shelf }) => { spots = shelf })
  const turn = (to: number) => {
    at = to
    stage.turnShelf(to)
    onTurn(to)
  }
  const rest = () => {
    clearInterval(timer)
    if (prefersStill()) return
    timer = window.setInterval(() => {
      if (!document.hidden && !document.querySelector(BUSY)) turn(at + 1)
    }, REST)
  }
  rest()
  return {
    turnTo: (x, y) => {
      // the last ones are drawn in front
      const spot = spots.findLast((s) => Math.abs(s.x - x) < s.size / 2 && Math.abs(s.y - y) < s.size / 2)
      if (!spot) return
      turn(spot.index)
      rest()
    },
    stop: () => {
      clearInterval(timer)
      offFrame()
    },
  }
}
