/* Five colours of light per cover, read in OKLCH so they keep the cover's hues but all glow equally well. */
import { clamp } from "./math"

/** Linear-RGB, 0..1. */
export type RGB = [number, number, number]

export interface Palette {
  /** five linear-RGB colours of light */
  pal: RGB[]
  /** pal[0] and pal[1] at full brightness */
  c1: RGB
  c2: RGB
  /** coarse hue (0..17) used to sort covers by colour; 99 for black and white */
  hue: number
  grey: boolean
  /** what the buttons and lit words take their colour from: never silver (the light in the room may be) */
  lit: RGB
  /** the five colours of the seek bar */
  string: RGB[]
}

/** Aurora's own blue-violet, for the controls where no cover gives a colour. In screen colours, 0..255. */
const OWN_KEY: RGB = [120, 150, 255]
const OWN_CONTROLS = {
  lit: OWN_KEY.map((v) => (v / 255) ** 2.2) as RGB,
  string: [[0.19, 0.31, 1], [0.36, 0.2, 0.95], [0.12, 0.3, 0.9], [0.25, 0.25, 1], [0.42, 0.16, 0.9]] as RGB[],
}

/** The light used until a cover has been read. */
export const PLACEHOLDER_PALETTE: Palette = {
  pal: Array.from({ length: 5 }, (): RGB => [0.3, 0.4, 0.6]),
  c1: [0.5, 2 / 3, 1],
  c2: [0.5, 2 / 3, 1],
  hue: 0,
  grey: false,
  ...OWN_CONTROLS,
}

/** The aurora's own colours, while nothing plays: green low down, violet above it. */
export const OWN_PALETTE: Palette = {
  pal: [[0.02, 0.62, 0.3], [0.02, 0.5, 0.42], [0.1, 0.22, 0.75], [0.36, 0.12, 0.8], [0.04, 0.55, 0.45]],
  c1: [0.35, 1, 0.68],
  c2: [0.55, 0.45, 1],
  hue: 0,
  grey: false,
  ...OWN_CONTROLS,
}

/** The land under a list: nearly black, with a little of the sky's colours in it. In screen colours, 0..255, so that
 *  the canvas and the stylesheet paint exactly the same. */
export function landOf(sky: RGB[]): RGB {
  return [0, 1, 2].map((i) => Math.round([8, 9, 13][i] + (14 * sky.reduce((sum, c) => sum + c[i], 0)) / sky.length)) as RGB
}

const hueOf = ([r, g, b]: RGB) => (Math.atan2(Math.sqrt(3) * (g - b), 2 * r - g - b) * 180) / Math.PI

/** The five colours of the sky over a song: its light, and always some of the aurora's own green and violet, so that a
 *  brown or grey cover still has an aurora over it. */
export function skyOver(palette: Palette): RGB[] {
  if (palette === OWN_PALETTE) return palette.pal
  const [a, b, , d] = palette.pal
  const [green, , , violet] = OWN_PALETTE.pal
  // neighbours on the colour wheel stand side by side: opposite colours mix to grey
  return [a, b, green, d, violet].sort((p, q) => hueOf(p) - hueOf(q))
}

function toLab(red: number, green: number, blue: number): RGB {
  const f = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
  const r = f(red)
  const g = f(green)
  const b = f(blue)
  const l = Math.cbrt(0.4122 * r + 0.5363 * g + 0.0514 * b)
  const m = Math.cbrt(0.2119 * r + 0.6807 * g + 0.1074 * b)
  const s = Math.cbrt(0.0883 * r + 0.2817 * g + 0.63 * b)
  return [
    0.2105 * l + 0.7936 * m - 0.0041 * s,
    1.978 * l - 2.4286 * m + 0.4506 * s,
    0.0259 * l + 0.7828 * m - 0.8087 * s,
  ]
}

function toLin(L: number, C: number, h: number): RGB {
  const a = C * Math.cos(h)
  const b = C * Math.sin(h)
  const l = (L + 0.3963 * a + 0.2158 * b) ** 3
  const m = (L - 0.1056 * a - 0.0639 * b) ** 3
  const s = (L - 0.0895 * a - 1.2915 * b) ** 3
  return [
    4.0767 * l - 3.3077 * m + 0.231 * s,
    -1.2684 * l + 2.6098 * m - 0.3413 * s,
    -0.0042 * l - 0.7034 * m + 1.7076 * s,
  ]
}

/** The most saturated in-gamut colour at this lightness and hue, up to chroma C. */
function glow(L: number, C: number, deg: number): RGB {
  const h = (deg * Math.PI) / 180
  for (let c = C; ; c -= 0.008) {
    const v = toLin(L, Math.max(c, 0), h)
    if (c <= 0 || (Math.max(...v) <= 1.02 && Math.min(...v) >= -0.004)) return v.map((x) => clamp(x)) as RGB
  }
}

const screen = (v: number) => Math.round(255 * (clamp(v) <= 0.0031308 ? 12.92 * clamp(v) : 1.055 * clamp(v) ** (1 / 2.4) - 0.055))
const luminance = (c: RGB) =>
  c.reduce((sum, v, i) => sum + [0.2126, 0.7152, 0.0722][i] * (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4), 0)

/** What --on-lit writing needs under it for 7:1 (tokens.css: #0a0b10). */
const LIT_LUMINANCE = 7 * (luminance([10, 11, 16]) + 0.05) - 0.05

/** The colour of buttons and lit words, from the colour of the light (both 0..255): its hue, as much of its colour as
 *  fits the screen, and no lighter than black writing needs. A grey or silver light gives Aurora's own blue-violet:
 *  a control is never white or silver. */
export function litOf(key: RGB): RGB {
  const [, a, b] = toLab(key[0] / 255, key[1] / 255, key[2] / 255)
  const want = Math.hypot(a, b)
  return want < 0.06 ? litOf(OWN_KEY) : litWith(want, Math.atan2(b, a))
}

/** The same from chroma and hue (radians). */
function litWith(want: number, h: number): RGB {
  let best: RGB = [255, 255, 255]
  let most = -1
  for (let L = 0.5; L <= 1; L += 0.004) {
    const inside = (c: number) => toLin(L, c, h).every((v) => v >= -0.002 && v <= 1.002)
    let fits = want
    if (!inside(want)) {
      let low = 0
      for (let i = 0; i < 12; i++) {
        const mid = (low + fits) / 2
        if (inside(mid)) low = mid
        else fits = mid
      }
      fits = low
    }
    if (fits <= most + 0.002) continue
    const lit = toLin(L, fits, h).map(screen) as RGB
    if (luminance(lit) < LIT_LUMINANCE) continue
    best = lit
    most = fits
    if (fits === want) break
  }
  return best
}

interface Lamp {
  i: number
  h: number
  L: number
  C: number
}

const lamp = (o: Lamp, dh = 0, dl = 0, k = 1): RGB =>
  glow(clamp(o.L * 0.35 + 0.47 + dl, 0.58, 0.84), clamp(o.C * 1.35, 0.105, 0.21) * k, o.h + dh)

/** The controls keep the cover's own strength of colour: the light in the room is stronger, and made a calm green neon. */
const litFor = (o: Lamp): RGB =>
  litWith(clamp(o.C * 1.15, 0.09, 0.3), (o.h * Math.PI) / 180).map((v) => (v / 255) ** 2.2) as RGB

/** A grey cover's controls take its one accent, if it is more than a few stray pixels, or the pale tint it has all over. */
function accentControls(accent: Lamp | undefined, vivid: number, tinted: number): Pick<Palette, "lit" | "string"> {
  if (!accent || (vivid < 24 && tinted < 460)) return OWN_CONTROLS
  const string = [lamp(accent), lamp(accent, 16), lamp(accent, -16), lamp(accent, 0, 0.05), lamp(accent, 28)]
  return { lit: litFor(accent), string }
}

/** Read the light of a cover from its pixels (RGBA, meant for a 48×48 picture). */
export function readPalette(pixels: Uint8ClampedArray): Palette {
  const B = 24
  const bins = Array.from({ length: B }, () => [0, 0, 0, 0, 0])
  let vivid = 0
  let tinted = 0
  let ta = 0
  let tb = 0
  for (let i = 0; i < pixels.length; i += 4) {
    const [L, a, b] = toLab(pixels[i] / 255, pixels[i + 1] / 255, pixels[i + 2] / 255)
    const C = Math.hypot(a, b)
    ta += a
    tb += b
    if (L < 0.13 || C < 0.02 || C / L < 0.085) continue
    tinted++
    if (C / L > 0.13) vivid++
    const q = bins[Math.floor(((((Math.atan2(b, a) / Math.PI) * 180 + 360) % 360) / 360) * B)]
    const w = (C * (0.55 + L * 0.5)) / 4
    q[0] += w
    q[1] += a * w
    q[2] += b * w
    q[3] += L * w
    q[4] += C * w
  }

  const s = bins.map((q, i) => q[0] + 0.5 * (bins[(i + 1) % B][0] + bins[(i + B - 1) % B][0]))
  const hueOf = (q: number[]) => ((Math.atan2(q[2], q[1]) / Math.PI) * 180 + 360) % 360
  const got: Lamp[] = []
  const apart = (h: number) => Math.min(180, ...got.map((o) => Math.abs(((h - o.h + 540) % 360) - 180)))
  while (got.length < 4) {
    let best: Lamp | null = null
    let top = 0
    for (let i = 0; i < B; i++) {
      const q = bins[i]
      if (!q[0]) continue
      const h = hueOf(q)
      const far = apart(h)
      if (far < 34 || (got.length && s[i] < Math.max(0.25, s[got[0].i] * 0.014))) continue
      const v = got.length ? s[i] ** 0.5 * (0.15 + far / 70) : s[i]
      if (v > top) {
        top = v
        best = { i, h, L: q[3] / q[0], C: q[4] / q[0] }
      }
    }
    if (!best) break
    got.push(best)
  }

  let pal: RGB[]
  let hue: number
  const grey = !got.length || vivid < 130
  if (grey) {
    // black and white: silver, leaning whichever way this picture leans, with its one accent if it has any
    const [m, n] = got
    const lean =
      Math.hypot(ta, tb) / (pixels.length / 4) > 0.008 ? ((Math.atan2(tb, ta) / Math.PI) * 180 + 360) % 360 : 255
    hue = 99
    pal = [
      glow(0.82, 0.045, lean),
      glow(0.7, 0.075, lean + 24),
      m ? lamp(m) : glow(0.72, 0.09, lean - 40),
      glow(0.9, 0.02, lean),
      n ? lamp(n) : glow(0.68, 0.08, lean - 22),
    ]
  } else {
    const [a, b, c, f] = got as (Lamp | undefined)[] as [Lamp, Lamp?, Lamp?, Lamp?]
    hue = Math.floor(a.h / 20)
    pal = [
      lamp(a),
      b ? lamp(b) : lamp(a, 32),
      c ? lamp(c) : lamp(a, -14, 0.1, 0.7),
      lamp(a, b ? 12 : -34, 0.05),
      f ? lamp(f) : b ? lamp(b, 22, 0.06) : lamp(a, 16, 0.08, 0.8),
    ]
  }

  // pale and cyan covers no longer light the room harder than the rest
  pal = pal.map((c) => {
    const Y = c[0] * 0.2126 + c[1] * 0.7152 + c[2] * 0.0722
    const k = Math.min(1, (0.36 / Y) ** 0.6)
    return c.map((v) => v * k) as RGB
  })
  const bright = (v: RGB) => {
    const m = Math.max(...v)
    return v.map((x) => x / m) as RGB
  }
  const controls = grey ? accentControls(got[0], vivid, tinted) : { lit: litFor(got[0]), string: pal }
  return { pal, c1: bright(pal[0]), c2: bright(pal[1]), hue, grey, ...controls }
}

/** What the seek bar is drawn with for the cover at `url`, given what was read last (null: that one could not be
 *  read). While the next cover is read the one before stays; without one there is nothing of it to keep. */
export function paletteShown(url: string | null, held: { url: string; palette: Palette | null } | null): Palette {
  return (url && held?.palette) || PLACEHOLDER_PALETTE
}

/** The middle of a picture that is wider or taller than a cover, as the pages show it: what lies beside it on a video's
 *  picture is no part of the cover, nor of its colours. */
export function drawSquare(to: CanvasRenderingContext2D, image: CanvasImageSource, size: number): void {
  const { naturalWidth: w = 0, naturalHeight: h = 0 } = image as HTMLImageElement
  const side = Math.min(w, h)
  if (side && w !== h) to.drawImage(image, (w - side) / 2, (h - side) / 2, side, side, 0, 0, size, size)
  else to.drawImage(image, 0, 0, size, size)
}

/** Palette of an already-loaded picture. Throws if the picture is from another origin without CORS. */
export function paletteOfImage(image: CanvasImageSource): Palette {
  const canvas = document.createElement("canvas")
  canvas.width = canvas.height = 48
  const ctx = canvas.getContext("2d", { willReadFrequently: true })
  if (!ctx) return PLACEHOLDER_PALETTE
  drawSquare(ctx, image, 48)
  return readPalette(ctx.getImageData(0, 0, 48, 48).data)
}

const CACHE_CAP = 600
const cache = new Map<string, Promise<Palette>>()

/** Remember the palette of a url; the oldest entry goes once there are more than 600. */
export function rememberPalette(url: string, palette: Promise<Palette>): void {
  cache.delete(url)
  cache.set(url, palette)
  if (cache.size > CACHE_CAP) cache.delete(cache.keys().next().value as string)
}

/** Load a cover (the 160 px one) with CORS, so that it can be read back and used as a texture. */
export function loadCover(url: string): Promise<HTMLImageElement> {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image()
    image.crossOrigin = "anonymous"
    image.fetchPriority = "low"
    image.onload = () => resolve(image)
    image.onerror = () => reject(new Error("cover failed to load"))
    image.src = url
  }).then(async (image) => {
    await ownTurn()
    return image
  })
}

let turns: Promise<unknown> = Promise.resolve()
/** Covers arrive several at a time, and each is read for its colours: one after the other, so that a frame can be drawn
 *  in between. */
function ownTurn(): Promise<unknown> {
  return (turns = turns.then(() => new Promise((go) => {
    const { port1, port2 } = new MessageChannel()
    port1.onmessage = () => {
      port1.close()
      go(null)
    }
    port2.postMessage(null)
  })))
}

/** The palette of the cover at `url`, cached by url. Rejects if it cannot be loaded, and may be retried. */
export function paletteFor(url: string): Promise<Palette> {
  const hit = cache.get(url)
  if (hit) return hit
  const palette = loadCover(url).then(paletteOfImage)
  rememberPalette(url, palette)
  palette.catch(() => {
    if (cache.get(url) === palette) cache.delete(url)
  })
  return palette
}
