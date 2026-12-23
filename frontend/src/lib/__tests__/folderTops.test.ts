import { describe, expect, it } from "vitest"
import type { FolderNode } from "@/types"
import { folderTops, folderTrail } from "../folderTops"

/** The tree as the server builds it from the folders that hold songs. */
function tree(songs: Record<string, number>): FolderNode[] {
  const roots: FolderNode[] = []
  for (const [path, count] of Object.entries(songs)) {
    let level = roots
    let at = ""
    for (const name of path.split("/").filter(Boolean)) {
      at += `/${name}`
      let node = level.find((n) => n.path === at)
      if (!node) level.push((node = { name, path: at, song_count: 0, subfolders: [] }))
      node.song_count += count
      level = node.subfolders!
    }
  }
  return roots
}
const seen = (songs: Record<string, number>, watched: string[]) =>
  folderTops(tree(songs), watched).map((top) => [top.name, top.path, top.song_count])

describe("folderTops", () => {
  it("starts at the watched folder, not at the root of the disk", () => {
    expect(seen({ "/home/u/Music/Bach": 3, "/home/u/Music/Liszt": 2 }, ["/home/u/Music"])).toEqual([
      ["Music", "/home/u/Music", 5],
    ])
  })

  it("reads Windows paths as the tree writes them", () => {
    expect(seen({ "/C:/Users/u/Music/Bach": 3 }, ["\\\\?\\c:\\Users\\u\\Music\\"])).toEqual([
      ["Music", "/C:/Users/u/Music", 3],
    ])
  })

  it("keeps a watched folder inside another one where it lies", () => {
    expect(seen({ "/m/Music": 1, "/m/Music/Live": 2 }, ["/m/Music", "/m/Music/Live"])).toEqual([
      ["Music", "/m/Music", 3],
    ])
  })

  it("takes the deepest folder that holds the songs when none is watched", () => {
    expect(seen({ "/home/u/Music/Bach": 3, "/home/u/Music/Liszt": 2 }, [])).toEqual([["Music", "/home/u/Music", 5]])
    expect(seen({ "/home/u/Music/Bach": 3 }, [])).toEqual([["Bach", "/home/u/Music/Bach", 3]])
  })

  it("adds the deepest folder of songs outside the watched ones", () => {
    expect(seen({ "/home/u/Music/a": 1, "/home/u/Downloads/new": 4 }, ["/home/u/Music"])).toEqual([
      ["Music", "/home/u/Music", 1],
      ["new", "/home/u/Downloads/new", 4],
    ])
  })

  it("names the parent when two tops have the same name", () => {
    expect(seen({ "/a/Music": 1, "/b/Music": 1 }, ["/a/Music", "/b/Music"]).map((t) => t[0])).toEqual(["a/Music", "b/Music"])
  })

  it("shows a watched folder that holds no song", () => {
    expect(seen({ "/a/Music": 1 }, ["/a/Music", "/disk/Old"])).toEqual([
      ["Music", "/a/Music", 1],
      ["Old", "/disk/Old", 0],
    ])
  })
})

describe("folderTrail", () => {
  it("leads from a top to the folder", () => {
    const tops = folderTops(tree({ "/home/u/Music/Bach/Suites": 3, "/home/u/Music/Liszt": 1 }), ["/home/u/Music"])
    expect(folderTrail(tops, "/home/u/Music/Bach/Suites").map((n) => n.name)).toEqual(["Music", "Bach", "Suites"])
    expect(folderTrail(tops, "/home/u")).toEqual([])
  })
})
