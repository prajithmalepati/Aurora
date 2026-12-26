/* Colours from a palette, for CSS, SVG and canvas. */
import { litOf, type Palette, type RGB } from "./palette"
import { clamp } from "./math"

const bytes = (c: RGB) => c.map((v) => Math.round(255 * Math.pow(clamp(v), 1 / 2.2)))

/** A linear-RGB colour as a CSS colour. */
export const rgb = (c: RGB) => `rgb(${bytes(c).join(" ")})`

/** The buttons' colour under a light given as `rgb(r g b)`. */
export const litCss = (key: string) => `rgb(${litOf(key.match(/\d+/g)!.map(Number) as RGB).join(" ")})`

/** `percent` of the colour, the rest white, mixed in OKLab. */
export const whitened = (c: RGB, percent: number) => `color-mix(in oklab, ${rgb(c)} ${percent}%, white)`

/** What the seek string is drawn with: the played line in the buttons' own colour, and a gradient for each of the two
 *  strands around it. */
export function stringInks(ctx: CanvasRenderingContext2D, width: number, palette: Palette): (string | CanvasGradient)[] {
  const ink = (list: number[], percent: number) => {
    const g = ctx.createLinearGradient(0, 0, width, 0)
    list.forEach((c, i) => {
      const colour = palette.string[c]
      try {
        g.addColorStop(i / (list.length - 1), whitened(colour, percent))
      } catch {
        // an engine whose canvas cannot read color-mix: mix in sRGB, which is close
        const k = percent / 100
        const mixed = bytes(colour).map((v) => Math.round(v * k + 255 * (1 - k)))
        g.addColorStop(i / (list.length - 1), `rgb(${mixed.join(" ")})`)
      }
    })
    return g
  }
  return [litCss(rgb(palette.lit)), ink([2, 3, 0], 85), ink([1, 4, 1], 85)]
}
