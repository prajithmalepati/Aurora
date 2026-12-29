/* The folders of a phone as a person ticks them: from the folders that hold songs directly (Android's own list) to
   the ones offered, top ones first. */
import type { Found } from "@/lib/android"

export interface Choice {
  path: string
  name: string
  /** songs in it and in all folders under it */
  songs: number
}

// the phone's own storage, or a card beside it
const VOLUME = /^\/storage\/(?:emulated\/\d+|[^/]+)/

/** A folder as a phone names it: "Music", "Download/Telegram", "SD card/Music". */
export function phoneName(path: string): string {
  const volume = VOLUME.exec(path)?.[0]
  if (!volume) return path
  const rest = path.slice(volume.length + 1)
  if (volume.startsWith("/storage/emulated/")) return rest || "Phone storage"
  return rest ? `SD card/${rest}` : "SD card"
}

const inside = (path: string, folder: string) => path.startsWith(`${folder}/`)
const depth = (path: string) => path.slice((VOLUME.exec(path)?.[0].length ?? 0) + 1).split("/").filter(Boolean).length

/** Every folder that holds songs, and the first folder above it: "Music" for its albums. Top ones first. */
export function folderChoices(found: Found[]): Choice[] {
  const paths = new Set(found.map((f) => f.path))
  for (const { path } of found) {
    const volume = VOLUME.exec(path)?.[0]
    if (!volume) continue
    const first = path.slice(volume.length + 1).split("/")[0]
    // "Android" holds other apps' things: only the folder with the songs is named there
    if (first && first !== "Android") paths.add(`${volume}/${first}`)
  }
  return [...paths]
    .map((path) => ({
      path,
      name: phoneName(path),
      songs: found.reduce((sum, f) => (f.path === path || inside(f.path, path) ? sum + f.songs : sum), 0),
    }))
    .sort((a, b) => Number(depth(a.path) > 1) - Number(depth(b.path) > 1)
      || (depth(a.path) > 1 ? a.name.localeCompare(b.name) : b.songs - a.songs || a.name.localeCompare(b.name)))
}

/** What is left to offer: nothing that lies inside a ticked folder. */
export function offered(choices: Choice[], ticked: string[]): Choice[] {
  return choices.filter((c) => !ticked.some((t) => inside(c.path, t)))
}

/** The ticked folders that are not inside another ticked one: what is read. */
export function outermost(ticked: string[]): string[] {
  return ticked.filter((path) => !ticked.some((t) => inside(path, t)))
}

/** Ticked to begin with: the Music folder if songs lie there, or the only folder there is. */
export function preticked(choices: Choice[]): string[] {
  const top = choices.filter((c) => depth(c.path) <= 1)
  const music = top.filter((c) => /(^|\/)Music$/.test(c.name))
  if (music.length) return music.map((c) => c.path)
  return top.length === 1 ? [top[0].path] : []
}
