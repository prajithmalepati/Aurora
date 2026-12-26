import { describe, expect, it } from "vitest"
import { addressFor, STORAGE, STORAGE_CHOICES } from "../serverAdd"

describe("choosing the kind of cloud storage", () => {
  it("offers the services by name, and any other WebDAV address", () => {
    expect(STORAGE_CHOICES.map(([, label]) => label)).toEqual(["TorBox", "Nextcloud", "Other (WebDAV)"])
  })

  it("fills in TorBox's address", () => {
    expect(addressFor("torbox", "https://mine.example/dav", "other")).toBe("https://webdav.torbox.app")
  })

  it("does not leave one service's address for another", () => {
    expect(addressFor("other", STORAGE.torbox.url, "torbox")).toBe("")
    expect(addressFor("nextcloud", STORAGE.torbox.url, "torbox")).toBe("")
  })

  it("keeps what the user typed, and fills in no example", () => {
    expect(addressFor("nextcloud", "https://mine.example/dav", "other")).toBe("https://mine.example/dav")
    expect(addressFor("nextcloud", "", "other")).toBe("")
  })
})
