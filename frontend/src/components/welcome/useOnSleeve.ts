import { useEffect, useRef } from "react"
import { stage } from "@/night/appStage"

/** Puts a button on one of the sleeves the scene draws. */
export function useOnSleeve(at: number) {
  const button = useRef<HTMLButtonElement>(null)
  // eslint-disable-next-line aurora/no-new-effect -- the scene alone knows where its sleeves stand
  useEffect(
    () =>
      stage.onFrame(({ shelf }) => {
        const spot = shelf.find((s) => s.index === at)
        if (!spot || !button.current) return
        const { style } = button.current
        for (const [name, value] of [["--x", spot.x - spot.size / 2], ["--y", spot.y - spot.size / 2], ["--n", spot.size]] as const) {
          const px = `${value.toFixed(1)}px`
          if (style.getPropertyValue(name) !== px) style.setProperty(name, px)
        }
      }),
    [at],
  )
  return button
}
