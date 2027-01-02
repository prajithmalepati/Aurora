import { beforeEach, expect, it, vi } from "vitest"

const invoke = vi.fn()
vi.mock("@tauri-apps/api/core", () => ({ invoke }))
vi.mock("../android", () => ({ onAndroid: true, PLUGIN: "plugin:aurora-mobile|" }))
// node has no FileReader
vi.stubGlobal("FileReader", class {
  result = ""
  onload = () => {}
  async readAsDataURL(content: Blob) {
    this.result = `data:x;base64,${Buffer.from(await content.arrayBuffer()).toString("base64")}`
    this.onload()
  }
})
const { saveFile } = await import("../saveFile")

beforeEach(() => void invoke.mockReset())

it("gives a phone the file with its name, and says whether it was saved", async () => {
  invoke.mockResolvedValueOnce({ saved: true }).mockResolvedValueOnce({ saved: false })
  const songs = new Blob(['{"a":"é"}'], { type: "application/json; charset=utf-8" })
  expect(await saveFile("Aurora library.json", songs)).toBe(true)
  const [command, sent] = invoke.mock.calls[0] as [string, { name: string; type: string; content: string }]
  expect(command).toBe("plugin:aurora-mobile|save_file")
  expect(sent).toMatchObject({ name: "Aurora library.json", type: "application/json" })
  expect(Buffer.from(sent.content, "base64").toString()).toBe('{"a":"é"}')
  expect(await saveFile("Aurora library.json", songs)).toBe(false)
})

it("keeps the ending of a playlist: no second one is written behind it", async () => {
  invoke.mockResolvedValue({ saved: true })
  await saveFile("Evening walk.m3u8", new Blob(["#EXTM3U"], { type: "audio/x-mpegurl" }))
  expect(invoke.mock.calls[0][1]).toMatchObject({ type: "application/octet-stream" })
})

it("says why a file could not be saved", async () => {
  invoke.mockRejectedValue({ message: "The file could not be saved: no room" })
  await expect(saveFile("a.json", new Blob(["{}"]))).rejects.toThrow("The file could not be saved: no room")
})
