import type { FolderNode, WatchedFolder } from "@/types"

/** what the server tells beside the folder itself; an older one does not */
export type Watched = WatchedFolder & { exists?: boolean; song_count?: number; folder_playlists?: boolean }

/** A Windows path or share with forward slashes; anywhere else a backslash is part of a name. */
export const slashed = (path: string) => (/^([a-z]:|\\\\)/i.test(path) ? path.replace(/\\/g, "/") : path)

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
  // the database writes UTC without saying so
  const then = new Date(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(when) ? `${when.replace(" ", "T")}Z` : when)
  const seconds = (then.getTime() - now) / 1000
  if (seconds > -60) return "just now"
  if (seconds < -30 * 86400) return `on ${then.toLocaleDateString()}`
  const [unit, size] = UNITS.find(([, s]) => -seconds >= s)!
  return new Intl.RelativeTimeFormat("en", { numeric: "auto" }).format(Math.round(seconds / size), unit)
}

export function folderFacts(folder: Watched, now = Date.now()): { gone: boolean; songs: number | undefined; looked: string } {
  return { gone: folder.exists === false, songs: folder.song_count, looked: ago(folder.last_scan_at ?? folder.created_at, now) }
}
