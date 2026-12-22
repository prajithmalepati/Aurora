import type { FolderNode } from "@/types"

const clean = (path: string) => path.replace(/[\\/]+$/, "")

/** How many songs lie in a folder and the folders in it; null when the library has none from there. */
export function songsUnder(tree: FolderNode[], path: string): number | null {
  const wanted = clean(path)
  for (const node of tree) {
    const here = clean(node.path)
    if (here === wanted) return node.song_count
    if (wanted.startsWith(here) && /[\\/]/.test(wanted[here.length] ?? "") && node.subfolders) return songsUnder(node.subfolders, path)
  }
  return null
}

/** The deepest folder that holds every song. */
export function commonRoot(tree: FolderNode[]): string | null {
  if (tree.length !== 1) return null
  let node = tree[0]
  while (node.subfolders?.length === 1 && node.subfolders[0].song_count === node.song_count) node = node.subfolders[0]
  return node.path
}

const UNITS: [Intl.RelativeTimeFormatUnit, number][] = [["day", 86400], ["hour", 3600], ["minute", 60]]

/** "3 hours ago", "yesterday", or the date when it is more than a month back. */
export function ago(when: string, now = Date.now()): string {
  const then = new Date(when)
  const seconds = (then.getTime() - now) / 1000
  if (seconds > -60) return "just now"
  if (seconds < -30 * 86400) return `on ${then.toLocaleDateString()}`
  const [unit, size] = UNITS.find(([, s]) => -seconds >= s)!
  return new Intl.RelativeTimeFormat("en", { numeric: "auto" }).format(Math.round(seconds / size), unit)
}
