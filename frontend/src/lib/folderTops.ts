/* The folder tree begins at the user's music, not at the root of the disk. */
import type { FolderNode } from "@/types"

/** A folder path as the tree writes it; Windows paths match in any case. */
function key(path: string): string {
  const bare = path.replace(/\\/g, "/").replace(/^\/\/\?\//, "").replace(/^\/+|\/+$/g, "")
  return /^[a-z]:/i.test(bare) ? `/${bare.toLowerCase()}` : `/${bare}`
}

const holds = (folder: string, path: string) => path === folder || path.startsWith(`${folder}/`)

/** The watched folders and, for songs outside them, the deepest folder that holds them. */
export function folderTops(tree: FolderNode[], watched: string[]): FolderNode[] {
  const wanted = watched.map(key)
  const tops: FolderNode[] = []
  const walk = (node: FolderNode) => {
    const at = key(node.path)
    if (wanted.includes(at)) return void tops.push(node)
    const below = node.subfolders ?? []
    if (!wanted.some((w) => holds(at, w))) {
      let deepest = node
      while (deepest.subfolders?.length === 1 && deepest.subfolders[0].song_count === deepest.song_count) {
        deepest = deepest.subfolders[0]
      }
      return void tops.push(deepest)
    }
    const loose = node.song_count > below.reduce((sum, child) => sum + child.song_count, 0)
    if (loose) tops.push(node)
    below.filter((child) => !loose || wanted.some((w) => holds(key(child.path), w))).forEach(walk)
  }
  tree.forEach(walk)

  watched.forEach((path, i) => {
    if (tops.some((top) => holds(key(top.path), wanted[i]))) return
    const bare = path.replace(/\\/g, "/").replace(/^\/\/\?\//, "").replace(/^\/+|\/+$/g, "")
    tops.push({ name: bare.slice(bare.lastIndexOf("/") + 1), path: `/${bare}`, song_count: 0 })
  })

  const twice = new Set(tops.map((t) => t.name).filter((name, i, all) => all.indexOf(name) !== i))
  return tops
    .map((top) => (twice.has(top.name) ? { ...top, name: top.path.split("/").slice(-2).join("/") } : top))
    .sort((a, b) => a.name.localeCompare(b.name))
}

/** The folders from a top down to `path`, or none when it lies under no top. */
export function folderTrail(tops: FolderNode[], path: string): FolderNode[] {
  for (const node of tops) {
    if (node.path === path) return [node]
    const below = folderTrail(node.subfolders ?? [], path)
    if (below.length) return [node, ...below]
  }
  return []
}
