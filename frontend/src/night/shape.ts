/* One definition of the corners, for the shaders, clip-path and CSS. Pills end in true half circles. Boxes take
   Apple's continuous corner: Bézier curves that leave the edge 1.528665 radii before the corner. Where only one curve
   can be named (a shader, CSS `corner-shape`), a superellipse with the reach and power below stays within 0.4 % of the
   radius of it. */
export const APPLE_REACH = 1.528665
export const SUPER = { reach: 1.2875, power: 2.73 }

/** The custom properties the stylesheets draw their continuous corners with. */
export const CORNER_VARS = {
  "--corner-shape": `superellipse(${Math.log2(SUPER.power).toFixed(3)})`,
  "--corner-reach": String(SUPER.reach),
}

/** Corner radii and curve power for a box of radius r, as the glass shader takes them. */
export function bend(r: number, box: { width: number; height: number }): { rx: number; ry: number; n: number } {
  const half = Math.min(box.width, box.height) / 2
  const pill = r >= box.height / 2 - 1
  const R = pill ? half : Math.min(half, r * SUPER.reach)
  return { rx: R, ry: R, n: pill ? 2 : SUPER.power }
}

/** The curve of one corner from the edge to the edge, as (distance back along the edge it leaves, distance in from
 *  it) in radii: move to the first point, then `C` for three points and `L` for one. */
const CORNER: [string, ...number[]][] = [
  ["C", 1.08849296, 0, 0.86840689, 0, 0.66993427, 0.065496],
  ["L", 0.63149399, 0.074911],
  ["C", 0.37282392, 0.16905899, 0.16906013, 0.37282401, 0.07491176, 0.63149399],
  ["L", 0.065496, 0.66993427],
  ["C", 0, 0.86840701, 0, 1.08849299, 0, APPLE_REACH],
]

/** A CSS `clip-path` for a w×h box with Apple's continuous corners. */
export function squircle(w: number, h: number, radius: number): string {
  const r = Math.min(radius, Math.min(w, h) / 2 / APPLE_REACH)
  const corners: ((a: number, b: number) => [number, number])[] = [
    (a, b) => [w - a, b],
    (a, b) => [w - b, h - a],
    (a, b) => [a, h - b],
    (a, b) => [b, a],
  ]
  const at = ([x, y]: [number, number]) => `${x.toFixed(2)} ${y.toFixed(2)}`
  const path = corners.map((turn, i) => {
    const point = (a: number, b: number) => at(turn(a * r, b * r))
    const curve = CORNER.map(([command, ...p]) => {
      const points: string[] = []
      for (let k = 0; k < p.length; k += 2) points.push(point(p[k], p[k + 1]))
      return command + points.join(" ")
    })
    return `${i ? "L" : "M"}${point(APPLE_REACH, 0)}${curve.join("")}`
  })
  return `path("${path.join("")}Z")`
}
