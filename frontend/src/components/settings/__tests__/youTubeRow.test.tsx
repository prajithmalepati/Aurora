import { afterEach, expect, it, vi } from "vitest"
import { act, draw, takeDown } from "@/test/miniDom"
import type { Addon } from "@/types"

vi.hoisted(() => {
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} })
  vi.stubGlobal("window", globalThis)
  vi.stubGlobal("addEventListener", () => {})
  vi.stubGlobal("removeEventListener", () => {})
})
const api = vi.hoisted(() => ({ get: vi.fn(), patch: vi.fn(), post: vi.fn(), putFile: vi.fn() }))
vi.mock("@/lib/api", () => ({ api, getBaseUrl: () => "", withToken: (u: string) => u, BASE_URL: () => "" }))
vi.mock("@/lib/toast", () => ({ toast: { error: vi.fn() } }))

const { useConnections } = await import("../groups/useConnections")
const { useAddonStore } = await import("@/stores/addonStore")

const youtube: Addon = {
  id: "aurora.youtube", name: "YouTube", version: "1", base_url: "builtin:aurora.youtube", enabled: false, fail_count: 0,
  last_ok_at: null, built_in: true, ready: false,
}

function Row() {
  const row = useConnections().find((r) => r.id === "youtube")
  return row ? <div>{row.line}{row.control}{row.below}<i data-press={!!row.press} /></div> : <p>no row</p>
}

async function open(addons: Addon[]) {
  api.get.mockImplementation(async (path: string) => ({ data: path === "/addons" ? addons : [] }))
  const page = await draw(<Row />)
  await act(async () => void (await new Promise((r) => setTimeout(r))))
  return page
}

afterEach(takeDown)

it("cannot be switched on without yt-dlp, and says where that is from", async () => {
  const page = await open([youtube])
  expect(page.text()).toContain("Aurora plays from YouTube through yt-dlp, a free program that is not on this computer yet.")
  expect(page.all((props) => !!props.href).map((props) => props.href)).toEqual(["https://github.com/yt-dlp/yt-dlp"])
  expect(page.button("Play from YouTube")).toMatchObject({ disabled: true, "aria-checked": false })
  expect(page.all((props) => props["data-press"] === true)).toEqual([])
})

it("shows the line to type where the system cannot install it, and a button where it can", async () => {
  const byHand = await open([youtube])
  expect(byHand.button("Install yt-dlp")).toBeUndefined()
  expect(byHand.text()).toContain("Paste this line there")
  await takeDown()

  const page = await open([{ ...youtube, can_install: true }])
  api.post.mockRejectedValueOnce(new Error("Windows could not install it. Is this computer online?"))
  await page.press("Install yt-dlp")
  expect(api.post).toHaveBeenCalledExactlyOnceWith("/addons/aurora.youtube/install", {})
  expect(page.text()).toContain("Is this computer online?")

  let done = () => {}
  api.post.mockReturnValueOnce(new Promise((resolve) => { done = () => resolve({ data: { deno: true } }) }))
  await page.press("Install yt-dlp")
  expect(page.text()).toContain("Windows is installing yt-dlp.")
  expect(page.text()).not.toContain("Is this computer online?")
  await act(async () => done())
  expect(page.button("Play from YouTube")).toMatchObject({ disabled: false, "aria-checked": false })
  expect(page.button("Install yt-dlp")).toBeUndefined()
})

it("offers Deno to whoever has yt-dlp without it, and says nothing where it is or has no use", async () => {
  for (const deno of [true, null, undefined]) {
    expect((await open([{ ...youtube, ready: true, can_install: true, deno }])).text()).not.toContain("Deno")
    await takeDown()
  }
  expect((await open([{ ...youtube, ready: true, deno: false }])).button("Install Deno")).toBeUndefined()
  await takeDown()
  const page = await open([{ ...youtube, ready: true, can_install: true, deno: false }])
  api.post.mockResolvedValueOnce({ data: { deno: true } })
  await page.press("Install Deno")
  expect(page.text()).not.toContain("Deno")
})

it("is switched on where yt-dlp is, and off where it has gone since", async () => {
  api.patch.mockResolvedValue({})
  const page = await open([{ ...youtube, ready: true }])
  expect(page.all((props) => props["data-press"] === true)).toHaveLength(1)
  await page.press("Play from YouTube")
  expect(api.patch).toHaveBeenCalledWith("/addons/aurora.youtube", { enabled: true })
  await act(async () => useAddonStore.setState({ addons: [{ ...youtube, enabled: true, ready: false }] }))
  expect(page.button("Play from YouTube")).toMatchObject({ disabled: false, "aria-checked": true })
})

it("is not there where the server has no such source, as in a phone app without Python", async () => {
  expect((await open([])).text()).toBe("no row")
})

it("takes yt-dlp as a file where it cannot be installed, and is on after the first one", async () => {
  api.patch.mockResolvedValue({}).mockClear()
  const page = await open([{ ...youtube, file: { version: null } }])
  const newest = page.all((props) => String(props.href).endsWith("/releases/latest/download/yt-dlp"))
  expect(newest).toHaveLength(1)
  expect(page.button("Play from YouTube")).toMatchObject({ disabled: true })
  const choose = async (name: string) => {
    const [input] = page.all((props) => props["data-yt-dlp-file"] === true) as { onChange: (e: unknown) => void }[]
    await act(async () => input.onChange({ target: { files: [new Blob([name])], value: "" } }))
    await act(async () => void (await new Promise((r) => setTimeout(r))))
  }
  api.putFile.mockRejectedValueOnce(new Error("This is not the file Aurora needs."))
  await choose("other")
  expect(page.text()).toContain("This is not the file Aurora needs.")
  expect(api.patch).not.toHaveBeenCalled()

  api.putFile.mockResolvedValue({ data: { version: "2026.12.12" } })
  await choose("yt-dlp")
  expect(page.text()).toContain("version 2026.12.12")
  expect(page.text()).not.toContain("This is not the file")
  expect(api.patch.mock.calls).toEqual([["/addons/aurora.youtube", { enabled: true }]])

  // a newer one does not switch on what the listener has switched off
  await act(async () => useAddonStore.setState({ addons: [{ ...youtube, ready: true, file: { version: "2026.12.12" } }] }))
  await choose("newer")
  expect(api.patch).toHaveBeenCalledOnce()
})
