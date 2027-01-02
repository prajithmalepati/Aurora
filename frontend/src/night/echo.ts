/* The scene lies below everything, so what scrolls over it hides it. Where it has to be seen all the same, over the rows
   that pass a page's head and behind a side panel, a copy of that part of it is shown there, made with every frame. */
import { stage } from "./appStage"
import { shrinker } from "./shrink"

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

/** The picture run together: made small in steps and large again in steps. In one step each its pixels would be seen as
 *  squares, that jump when a cover passes behind them. The first step, from the scene, is night/shrink.ts. */
const STEPS = [4, 2, 1, 2]
const sizeOf = (place: Place, soft: number, finer: number) => [place.w, place.h].map((v) => Math.max(1, Math.ceil((v / soft) * finer)))

function frost(sheets: HTMLCanvasElement[], picture: ImageData, place: Place, soft: number): HTMLCanvasElement {
  let last: HTMLCanvasElement | null = null
  STEPS.forEach((finer, i) => {
    const sheet = (sheets[i] ??= document.createElement("canvas"))
    const [wide, high] = last ? sizeOf(place, soft, finer) : [picture.width, picture.height]
    if (sheet.width !== wide) sheet.width = wide
    if (sheet.height !== high) sheet.height = high
    const paint = sheet.getContext("2d", { alpha: false })!
    paint.imageSmoothingQuality = "high"
    if (last) paint.drawImage(last, 0, 0, last.width, last.height, 0, 0, wide, high)
    else paint.putImageData(picture, 0, 0)
    last = sheet
  })
  return last!
}

/** Keeps `canvas` the picture of what lies at `place()` of the window; null while it is not needed. */
export function echo(canvas: HTMLCanvasElement, place: () => Place | null, pane?: Pane): () => void {
  const paint = canvas.getContext("2d", { alpha: false })
  let shown = false
  const show = (now: boolean) => {
    if (shown !== now) canvas.toggleAttribute("data-live", (shown = now))
  }
  const fit = (wide: number, high: number) => {
    if (canvas.width !== wide) canvas.width = wide
    if (canvas.height !== high) canvas.height = high
  }
  let at: Place | null = null
  const sheets: HTMLCanvasElement[] = []
  const small = pane && shrinker((picture) => {
    if (!paint || !at) return
    const soft = frost(sheets, picture, at, pane.soft)
    const { width: wide, height: high } = picture
    fit(wide, high)
    paint.drawImage(soft, 0, 0, soft.width, soft.height, 0, 0, wide, high)
    paint.globalCompositeOperation = "darken"
    paint.fillStyle = pane.most
    paint.fillRect(0, 0, wide, high)
    paint.globalCompositeOperation = "source-over"
    paint.fillStyle = pane.over
    paint.fillRect(0, 0, wide, high)
    show(true)
  })
  // the scene's picture can only be read in the frame that drew it
  const off = stage.onPicture((scene) => {
    at = paint && place()
    if (!at || !small) show(!!at)
    if (!at || !at.w || !at.h) return
    const k = scene.width / window.innerWidth
    const [x, y, w, h] = [at.x, at.y, at.w, at.h].map((v) => Math.round(v * k))
    if (small) {
      const [wide, high] = sizeOf(at, pane.soft, STEPS[0])
      return small.take(scene, [x, y, w, h], wide, high)
    }
    // pixel for pixel
    fit(w, h)
    paint!.imageSmoothingEnabled = false
    paint!.drawImage(scene, x, y, w, h, 0, 0, w, h)
  })
  return () => {
    off()
    small?.stop()
    canvas.removeAttribute("data-live")
  }
}
