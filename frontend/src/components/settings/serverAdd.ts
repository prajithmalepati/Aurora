/* The two rows that connect something: their names and lines, which the search of Settings reads too. */
export const ADD_SERVER = { id: "server-add", name: "Connect a server", line: "Navidrome, Jellyfin, gonic, Airsonic and others. Its songs join your library." }
export const ADD_STORAGE = {
  id: "storage-add",
  name: "Connect cloud storage",
  line: "WebDAV: TorBox, Real-Debrid, Nextcloud, a NAS and others. Its songs join your library.",
}

export type StorageKind = "torbox" | "nextcloud" | "other"

interface Storage {
  label: string
  /** the service's one address; empty where each user has their own */
  url: string
  /** what to type, in one line under the choice */
  line: string
  placeholder: string
}

const ANY_ADDRESS = "Address of your WebDAV folder, starting with https://"

export const STORAGE: Record<StorageKind, Storage> = {
  torbox: {
    label: "TorBox",
    url: "https://webdav.torbox.app",
    line: "Your TorBox email and password. Signed up with Google or Apple? Type torbox and your API key.",
    placeholder: ANY_ADDRESS,
  },
  nextcloud: {
    label: "Nextcloud",
    url: "",
    line: "Your Nextcloud user name and password, or an app password. The address ends in your user name.",
    placeholder: "https://your-server/remote.php/dav/files/USERNAME/",
  },
  other: {
    label: "Other (WebDAV)",
    url: "",
    line: "The WebDAV address, user name and password your service gives you.",
    placeholder: ANY_ADDRESS,
  },
}

export const STORAGE_CHOICES = (Object.keys(STORAGE) as StorageKind[]).map((kind) => [kind, STORAGE[kind].label] as const)

/** The address after another storage is chosen: its own, else what the user typed, not another service's. */
export const addressFor = (next: StorageKind, typed: string, before: StorageKind) =>
  STORAGE[next].url || (typed === STORAGE[before].url ? "" : typed)
