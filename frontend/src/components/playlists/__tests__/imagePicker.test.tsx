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
})
