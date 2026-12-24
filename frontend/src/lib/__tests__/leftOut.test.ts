import { describe, expect, it } from "vitest"
import { leftOutOfList } from "@/lib/leftOut"

const file = { file_path: "/m/a.flac" }
const none = { file_path: null }

describe("leftOutOfList", () => {
  it("says how many songs a list of paths cannot hold", () => {
    expect(leftOutOfList("m3u8", [file, none])).toBe("1 song is not in the file: it has no file on this computer")
    expect(leftOutOfList("m3u", [none, none, file])).toBe("2 songs are not in the file: they have no file on this computer")
  })

  it("says nothing when all are in it", () => {
    expect(leftOutOfList("m3u8", [file])).toBeNull()
    expect(leftOutOfList("json", [file, none])).toBeNull()
  })
})
