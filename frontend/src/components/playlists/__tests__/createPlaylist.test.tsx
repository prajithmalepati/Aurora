import { afterEach, describe, expect, it, vi } from "vitest"
import { draw, act, takeDown } from "@/test/miniDom"
import { CreatePlaylistDialog } from "../CreatePlaylistDialog"
import { api } from "@/lib/api"
import { toast } from "@/lib/toast"

const createPlaylist = vi.hoisted(() => vi.fn().mockResolvedValue(7))
vi.mock("@/stores/playlistStore", () => ({
  usePlaylistStore: (pick: (s: unknown) => unknown) => pick({ createPlaylist }),
}))
vi.mock("@/lib/api", () => ({ api: { upload: vi.fn() }, dataUrlToBlob: () => new Blob([], { type: "image/png" }) }))
vi.mock("@/lib/toast", () => ({ toast: { error: vi.fn() } }))
// the dialog is its form, the picker one button that gives a picture
const pass = vi.hoisted(() => ({ children }: { children: React.ReactNode }) => children)
vi.mock("@/components/ui/dialog", () => ({ Dialog: pass, DialogContent: pass, DialogFooter: pass, DialogHeader: pass, DialogTitle: pass }))
vi.mock("@/components/ui/button", () => ({ Button: () => null }))
vi.mock("@/components/ui/input", () => ({
  Input: ({ onChange }: { onChange: (e: unknown) => void }) => (
    <button onClick={() => onChange({ target: { value: "Road" } })}>name it</button>
  ),
}))
vi.mock("@/components/playlists/PlaylistImagePicker", () => ({
  PlaylistImagePicker: ({ onImageChange }: { onImageChange: (url: string) => void }) => (
    <button onClick={() => onImageChange("data:image/png;base64,AA")}>picture</button>
  ),
}))

afterEach(takeDown)

describe("a new playlist whose picture is refused", () => {
  it("is there all the same: said once, and the dialog closes", async () => {
    vi.mocked(api.upload).mockRejectedValue(new Error("too large"))
    const onOpenChange = vi.fn()
    const dialog = await draw(<CreatePlaylistDialog open onOpenChange={onOpenChange} onElsewhere={() => {}} />)
    await dialog.press("name it")
    await dialog.press("picture")
    const form = dialog.all((_, el) => el.tagName === "FORM")[0]
    await act(async () => (form.onSubmit as (e: unknown) => Promise<void>)({ preventDefault() {} }))
    expect(createPlaylist).toHaveBeenCalledTimes(1)
    expect(onOpenChange).toHaveBeenCalledWith(false)
    expect(toast.error).toHaveBeenCalledWith("The playlist is there, its picture could not be added")
  })
})
