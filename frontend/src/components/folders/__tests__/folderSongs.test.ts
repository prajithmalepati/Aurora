import { afterEach, describe, expect, it, vi } from "vitest"
import type { Song } from "@/types"
import { FIRST, readFolder, type FolderList } from "../folderSongs"

/** A server with `total` songs in every folder; each answer waits until it is let go. */
function server(total: number) {
  const asked: { url: string; answer: () => void; fail: () => void }[] = []
  vi.stubGlobal("fetch", vi.fn((url: string) => new Promise((resolve) => {
    const limit = Number(new URL(url, "http://x").searchParams.get("limit"))
    const data = Array.from({ length: Math.min(limit, total) }, (_, i) => ({ id: i + 1 }) as Song)
    asked.push({
      url,
      answer: () => resolve({ ok: true, json: async () => ({ data, meta: { total }, message: "ok" }) }),
      fail: () => resolve({ ok: false, status: 500, statusText: "", json: async () => ({ detail: "disk gone" }) }),
    })
  })))
  return asked
}

const settle = () => new Promise((done) => setTimeout(done))

function read(total: number) {
  const asked = server(total)
  const told: FolderList[] = []
  const drop = readFolder("a\n", "/music/a", true, (list) => told.push(list))
  return { asked, told, drop }
}

// the stores read what was kept as they are loaded
vi.hoisted(() => vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {} }))
afterEach(() => vi.unstubAllGlobals())

describe("reading a folder", () => {
  it(`asks once for a folder of ${FIRST} songs or fewer`, async () => {
    const { asked, told } = read(FIRST)
    asked[0].answer()
    await settle()
    expect(asked).toHaveLength(1)
    expect(told).toMatchObject([{ total: FIRST, whole: true, error: null }])
    expect(await told[0].all).toHaveLength(FIRST)
  })

  it("shows the first songs of a larger one, and gives all of them to what waits", async () => {
    const { asked, told } = read(500)
    asked[0].answer()
    await settle()
    expect(told[0]).toMatchObject({ total: 500, whole: false })
    expect(told[0].songs).toHaveLength(FIRST)
    // Play Folder pressed now
    const played = vi.fn()
    void told[0].all.then(played)
    await settle()
    expect(played).not.toHaveBeenCalled()
    asked[1].answer()
    await settle()
    expect(played.mock.calls[0][0]).toHaveLength(500)
    expect(told[1]).toMatchObject({ total: 500, whole: true })
  })

  it("says nothing of an answer that comes after the folder was left", async () => {
    const { asked, told, drop } = read(500)
    drop()
    asked[0].answer()
    await settle()
    expect(told).toEqual([])
    // and does not ask for the rest
    expect(asked).toHaveLength(1)
  })

  it("keeps the rest from a folder that was left, but not from what waits for it", async () => {
    const { asked, told, drop } = read(500)
    asked[0].answer()
    await settle()
    drop()
    asked[1].answer()
    await settle()
    expect(told).toHaveLength(1)
    expect(await told[0].all).toHaveLength(500)
  })

  it("does not leave the first songs looking like all when the rest fails", async () => {
    const { asked, told } = read(500)
    asked[0].answer()
    await settle()
    asked[1].fail()
    await settle()
    expect(told[1]).toMatchObject({ songs: [], total: 0, error: "disk gone" })
    expect(await told[0].all).toBeNull()
  })
})
