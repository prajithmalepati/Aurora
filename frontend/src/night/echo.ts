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
  /** px over which the picture runs together, as through frosted glass */
  soft: number
  /** no part of the picture is lighter than this, or words over a white cover could not be read */
  most: string
  /** what lies over it, as a CSS colour */
  over: string
}

/** The picture of `from`, run together: made small in steps and large again in steps. In one step each its pixels would be
 *  seen as squares, that jump when a cover passes behind them. */
function frost(sheets: HTMLCanvasElement[], from: HTMLCanvasElement, [x, y, w, h]: number[], place: Place, soft: number): HTMLCanvasElement {
  const steps = [4, 2, 1, 2]
  let last = from
  let cut = [x, y, w, h]
  steps.forEach((finer, i) => {
    const sheet = (sheets[i] ??= document.createElement("canvas"))
    const [wide, high] = [place.w, place.h].map((v) => Math.max(1, Math.ceil((v / soft) * finer)))
    if (sheet.width !== wide) sheet.width = wide
    if (sheet.height !== high) sheet.height = high
    const paint = sheet.getContext("2d", { alpha: false })!
    paint.imageSmoothingQuality = "high"
    paint.drawImage(last, cut[0], cut[1], cut[2], cut[3], 0, 0, wide, high)
    last = sheet
    cut = [0, 0, wide, high]
  })
  return last
}

/** Keeps `canvas` the picture of what lies at `place()` of the window; null while it is not needed. */
export function echo(canvas: HTMLCanvasElement, place: () => Place | null, pane?: Pane): () => void {
  const paint = canvas.getContext("2d", { alpha: false })
  let shown = false
  const sheets: HTMLCanvasElement[] = []
  // the scene's picture can only be read in the frame that drew it
  const off = stage.onPicture((scene) => {
    const at = paint && place()
    if (shown !== !!at) canvas.toggleAttribute("data-live", (shown = !!at))
    if (!at || !at.w || !at.h) return
    const k = scene.width / window.innerWidth
    const [x, y, w, h] = [at.x, at.y, at.w, at.h].map((v) => Math.round(v * k))
    const [wide, high] = pane ? [at.w, at.h].map((v) => Math.ceil((v / pane.soft) * 4)) : [w, h]
    if (canvas.width !== wide) canvas.width = wide
    if (canvas.height !== high) canvas.height = high
    // a pane is the picture run together; the rest is taken as it is, pixel for pixel
    paint!.imageSmoothingEnabled = !!pane
    if (!pane) return paint!.drawImage(scene, x, y, w, h, 0, 0, wide, high)
    const soft = frost(sheets, scene, [x, y, w, h], at, pane.soft)
    paint!.drawImage(soft, 0, 0, soft.width, soft.height, 0, 0, wide, high)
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
