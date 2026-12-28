import { stage } from "./appStage"
import { litCss, rgb } from "./ink"
import type { SceneFrame } from "./scene"

/** What the page itself shows of a frame: the colour of the light, and the small cover while its copy is in the air. */
export function paintPage() {
  let key = ""
  let aside = ""
  let land = ""
  let sky: SceneFrame["sky"] | null = null
  return (frame: SceneFrame) => {
    const root = document.documentElement
    if (frame.key !== key) {
      key = frame.key
      root.style.setProperty("--night-key", key)
      root.style.setProperty("--night-lit", litCss(key))
    }
    if (frame.land !== land) root.style.setProperty("--night-land", (land = frame.land))
    if (frame.sky !== sky) {
      sky = frame.sky
      sky.forEach((colour, i) => root.style.setProperty(`--sky-${i}`, rgb(colour)))
    }
    root.toggleAttribute("data-night-flying", frame.flying)
    // the song page takes the ground over and gives it back; without 3D graphics there is none
    if (!frame.flying) root.toggleAttribute("data-ground", stage.gpu && frame.shore.a > 0.5)
    const next = frame.aside.toFixed(3)
    // on the one page that reads it: on the root it would have the browser style every element again, with every frame
    if (next !== aside) document.querySelector<HTMLElement>(".night-now")?.style.setProperty("--aside", (aside = next))
  }
}
