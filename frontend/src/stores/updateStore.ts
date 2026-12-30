import { create } from "zustand"

export type UpdateStatus = "idle" | "available" | "downloading" | "installed" | "error"

/** The last look that found nothing newer. It is kept over a restart. */
interface Newest {
  at: number
  version: string
}

const KEY = "aurora-update-newest"

function kept(): Newest | null {
  try {
    const read = JSON.parse(localStorage.getItem(KEY) ?? "null") as Newest | null
    return typeof read?.at === "number" && typeof read.version === "string" ? read : null
  } catch {
    return null
  }
}

interface UpdateState {
  status: UpdateStatus
  availableVersion: string | null
  /** Runs the real install for the current update:
   *  native downloadAndInstall, or open-release-page on the Linux/GitHub path.
   *  Set when an update is found; null otherwise. */
  install: (() => Promise<void>) | null

  newest: Newest | null
  lookFailed: boolean

  setNewest: (version: string) => void
  setLookFailed: () => void
  setAvailable: (version: string, install: () => Promise<void>) => void
  setDownloading: () => void
  setDownloadFailed: () => void
  setInstalled: () => void
}

export const useUpdateStore = create<UpdateState>((set) => ({
  status: "idle",
  availableVersion: null,
  install: null,
  newest: kept(),
  lookFailed: false,

  setNewest: (version) => {
    const newest = { at: Date.now(), version }
    try {
      localStorage.setItem(KEY, JSON.stringify(newest))
    } catch {
      // kept for this run only
    }
    set({ newest, lookFailed: false })
  },
  setLookFailed: () => set({ lookFailed: true }),
  // a look that answers late says nothing about a download that runs or is done
  setAvailable: (version, install) =>
    set((s) => (s.status === "downloading" || s.status === "installed" ? s : { status: "available", availableVersion: version, install, lookFailed: false })),
  setDownloading: () => set({ status: "downloading" }),
  setDownloadFailed: () => set({ status: "available" }),
  setInstalled: () => set({ status: "installed", install: null }),
}))
