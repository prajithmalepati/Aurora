/* The scene lies below everything, so what scrolls over it hides it. Where it has to be seen all the same, over the rows
   that pass a page's head and behind a side panel, a copy of that part of it is shown there, made with every frame. */
import { stage } from "./appStage"

interface Place {
  x: number
  y: number
  w: number
  h: number
}

export interface Pane {
  /** px that become one: the picture is seen as through frosted glass */
  soft: number
  /** no part of the picture is lighter than this, or words over a white cover could not be read */
  most: string
  /** what lies over it, as a CSS colour */
  over: string
}

/** Keeps `canvas` the picture of what lies at `place()` of the window; null while it is not needed. */
export function echo(canvas: HTMLCanvasElement, place: () => Place | null, pane?: Pane): () => void {
  const paint = canvas.getContext("2d", { alpha: false })
  let shown = false
  // the scene's picture can only be read in the frame that drew it
  const off = stage.onPicture((scene) => {
    const at = paint && place()
    if (shown !== !!at) canvas.toggleAttribute("data-live", (shown = !!at))
    if (!at || !at.w || !at.h) return
    const k = scene.width / window.innerWidth
    const [x, y, w, h] = [at.x, at.y, at.w, at.h].map((v) => Math.round(v * k))
    const [wide, high] = pane ? [at.w, at.h].map((v) => Math.ceil(v / pane.soft)) : [w, h]
    if (canvas.width !== wide) canvas.width = wide
    if (canvas.height !== high) canvas.height = high
    // a pane is the picture made small; the rest is taken as it is, pixel for pixel
    paint!.imageSmoothingEnabled = !!pane
    paint!.imageSmoothingQuality = "high"
    paint!.drawImage(scene, x, y, w, h, 0, 0, wide, high)
    if (!pane) return
    paint!.globalCompositeOperation = "darken"
    paint!.fillStyle = pane.most
    paint!.fillRect(0, 0, wide, high)
    paint!.globalCompositeOperation = "source-over"
    paint!.fillStyle = pane.over
    paint!.fillRect(0, 0, wide, high)
  })
  return () => {
    off()
    canvas.removeAttribute("data-live")
  }
}
