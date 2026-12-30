import { afterEach, describe, expect, it } from "vitest"
import { draw, takeDown } from "@/test/miniDom"
import { playlistThumbnail } from "@/lib/playlistImage"
import { PlaylistImagePicker } from "../PlaylistImagePicker"

afterEach(takeDown)

const grounds = async (name: string) => {
  const page = await draw(<PlaylistImagePicker name={name} imageDataUrl={null} onImageChange={() => {}} />)
  return page.all((props) => !!(props.style as { background?: string } | undefined)?.background).map((props) => (props.style as { background: string }).background)
}

describe("the picture of a new playlist", () => {
  it("is chosen, not uploaded", async () => {
    const page = await draw(<PlaylistImagePicker name="Road" imageDataUrl={null} onImageChange={() => {}} />)
    expect(page.text()).toContain("Choose a picture")
    expect(page.text()).not.toContain("Upload")
  })
  it("is the tile the side bar will show for its name, and has no color before there is one", async () => {
    expect(await grounds("Road")).toEqual([playlistThumbnail("Road")])
    expect(await grounds(" Road ")).toEqual([playlistThumbnail("Road")])
    expect(await grounds("")).toEqual(["var(--panel)"])
  })
  it("shows the sign of a picture until there is a name or a picture", async () => {
    // one sign is the hover's
    const signs = async (name: string, imageDataUrl: string | null = null) => {
      const page = await draw(<PlaylistImagePicker name={name} imageDataUrl={imageDataUrl} onImageChange={() => {}} />)
      return page.all((props) => String(props.className).includes("lucide-image-plus")).length
    }
    expect(await signs("")).toBe(2)
    expect(await signs("  ")).toBe(2)
    expect(await signs("Road")).toBe(1)
    expect(await signs("", "data:image/png;base64,AA==")).toBe(1)
  })
})
