/** Corner radii and curve power for a box. Pills stretch into their straight sides; other boxes ease into the
 *  turn about 1.4 times earlier than a circle would. */
export function bend(r: number, box: { height: number }): { rx: number; ry: number; n: number } {
  return r >= box.height / 2 - 1
    ? { ry: box.height / 2, rx: box.height * 0.66, n: 2.35 }
    : { ry: r * 1.42, rx: r * 1.42, n: 3 }
}

/** A CSS `clip-path` for a w×h box with continuous-curvature corners. */
export function squircle(w: number, h: number, radius: number): string {
  const r = radius * 1.42
  const p: string[] = []
  const M = 14
  const corner = (cx: number, cy: number, sx: number, sy: number, reverse: boolean) => {
    for (let i = 0; i <= M; i++) {
      const t = (((reverse ? M - i : i) / M) * Math.PI) / 2
      p.push(`${(cx + sx * r * Math.cos(t) ** (2 / 3)).toFixed(2)} ${(cy + sy * r * Math.sin(t) ** (2 / 3)).toFixed(2)}`)
    }
  }
  corner(w - r, r, 1, -1, true)
  corner(w - r, h - r, 1, 1, false)
  corner(r, h - r, -1, 1, true)
  corner(r, r, -1, -1, false)
  return `path("M${p.join("L")}Z")`
}
