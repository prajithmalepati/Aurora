export const lerp = (a: number, b: number, t: number) => a + (b - a) * t
export const clamp = (x: number, a = 0, b = 1) => Math.max(a, Math.min(b, x))
/** ms: a screen faster than 100 pictures a second gets every second one or fewer, 60 to 82 a second: nobody sees more of
 *  a light that only drifts, and each costs the same. A frame this close to the last one is left out */
export const TOO_SOON = 9.5
export const smooth = (a: number, b: number, x: number) => {
  const t = clamp((x - a) / (b - a))
  return t * t * (3 - 2 * t)
}
