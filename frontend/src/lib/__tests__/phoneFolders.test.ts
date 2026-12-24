import { describe, expect, it } from "vitest"
import { folderChoices, offered, outermost, phoneName, preticked } from "../phoneFolders"

const PHONE = "/storage/emulated/0"
const CARD = "/storage/1A2B-3C4D"

describe("phoneName", () => {
  it("leaves out where the phone keeps its storage", () => {
    expect(phoneName(`${PHONE}/Download/Telegram`)).toBe("Download/Telegram")
    expect(phoneName(PHONE)).toBe("Phone storage")
    expect(phoneName(`${CARD}/Music`)).toBe("SD card/Music")
    expect(phoneName(CARD)).toBe("SD card")
    expect(phoneName("/home/you/Music")).toBe("/home/you/Music")
  })
})

describe("folderChoices", () => {
  const choices = folderChoices([
    { path: `${PHONE}/Music/Satie/Gnossiennes`, songs: 3 },
    { path: `${PHONE}/Music/Ravel`, songs: 2 },
    { path: `${PHONE}/Download`, songs: 7 },
    { path: `${CARD}/Songs`, songs: 1 },
    { path: `${PHONE}/Android/media/chat/Audio`, songs: 4 },
  ])

  it("offers the top folders first, with all that lies under them", () => {
    expect(choices.map((c) => `${c.name} ${c.songs}`)).toEqual([
      "Download 7", "Music 5", "SD card/Songs 1",
      "Android/media/chat/Audio 4", "Music/Ravel 2", "Music/Satie/Gnossiennes 3",
    ])
  })

  it("does not offer a folder inside a ticked one again", () => {
    expect(offered(choices, [`${PHONE}/Music`]).map((c) => c.name)).toEqual(
      ["Download", "Music", "SD card/Songs", "Android/media/chat/Audio"])
    expect(outermost([`${PHONE}/Music/Ravel`, `${PHONE}/Music`, `${PHONE}/Download`])).toEqual(
      [`${PHONE}/Music`, `${PHONE}/Download`])
  })

  it("ticks Music when songs lie there, and takes it for no other folder", () => {
    expect(preticked(choices)).toEqual([`${PHONE}/Music`])
    expect(preticked(folderChoices([{ path: `${PHONE}/Download`, songs: 2 }]))).toEqual([`${PHONE}/Download`])
    expect(preticked(folderChoices([{ path: `${PHONE}/Download`, songs: 2 }, { path: `${CARD}/Songs`, songs: 1 }]))).toEqual([])
    expect(preticked([])).toEqual([])
  })
})
