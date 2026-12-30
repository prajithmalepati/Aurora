import { describe, expect, it, vi } from "vitest"
import { run } from "@/components/menu/actions"
import { folderTarget } from "@/components/menu/targets"
import { api } from "@/lib/api"

vi.hoisted(() => vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} }))
vi.mock("@/lib/api", () => ({ api: { get: vi.fn().mockResolvedValue({ data: [] }), post: vi.fn().mockResolvedValue({ data: { created: 2 } }) } }))

const asked = async (...of: Parameters<typeof folderTarget>) => {
  const target = folderTarget(...of)
  if (target.kind !== "folder") throw new Error(target.kind)
  await target.music.load()
  return new URL(vi.mocked(api.get).mock.lastCall![0], "http://here").searchParams
}

describe("the menu of a folder", () => {
  it("is about what is below it too", async () => {
    expect((await asked("/m")).get("recursive")).toBe("true")
  })

  it("is about the folder alone when the page shows it so", async () => {
    expect((await asked("/m", false)).get("recursive")).toBeNull()
  })

  it("makes the playlists of that folder", () => {
    run("makePlaylists", folderTarget("/m/a"))
    expect(api.post).toHaveBeenCalledWith("/folders/playlists", { path: "/m/a" })
  })
})
