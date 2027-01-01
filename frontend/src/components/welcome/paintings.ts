/* What Aurora shows of covers before it knows any music: paintings whose painters died long ago, as pictures the Art
   Institute of Chicago gives away (CC0). The number is the one of the work at artic.edu/artworks. */
import type { SceneCover } from "@/night/scene"

const files = import.meta.glob<string>("./paintings/*.webp", { eager: true, query: "?url&no-inline", import: "default" })

/** in the order they stand: neighbours differ in colour and light */
const WORKS: [file: string, work: number][] = [
  ["woman-at-the-piano", 25825], ["poppies", 94240], ["great-wave", 77333], ["bewitched-mill", 9021], ["water-lilies", 16568],
  ["flower-clouds", 76395], ["rainy-day", 20684], ["two-sisters", 14655], ["love-of-winter", 109780], ["still-life", 110982],
  ["boats-at-rest", 121377], ["girl-by-the-window", 154235], ["arlesiennes", 19339], ["magnolias", 100829], ["duivendrecht", 144467],
  ["longchamp", 81533], ["song-of-the-lark", 94841], ["ari-redon", 68418], ["woman-reading", 14591], ["tarpon-springs", 64729],
  ["two-poplars", 8980], ["bedroom", 28560],
]

export const PAINTINGS: SceneCover[] = WORKS.map(([file, work]) => ({
  id: `painting:${work}`, thumbUrl: files[`./paintings/${file}-160.webp`], heroUrl: files[`./paintings/${file}.webp`], letter: "", hue: 0,
}))
