import { api } from "@/lib/api"
import { onAndroid } from "@/lib/android"
import { toast } from "@/lib/toast"
import { clockTime } from "@/lib/utils"
import { openUrl } from "@tauri-apps/plugin-opener"
import { useUpdateStore } from "@/stores/updateStore"

let startupCheckDone = false
let looking: Promise<void> | null = null
/** only the Settings button has asked for the look under way */
let byHand = true

/**
 * Check for app updates. Tries the native Tauri updater first;
 * on Linux deb installs (no APPIMAGE env), falls back to a
 * GitHub API version comparison. Both ways go through the listener's
 * proxy: the shell and the server know it, the window does not.
 *
 * @param manual  true when triggered from the Settings button, whose row says what came of it: no toast then
 */
export function checkForUpdates(manual: boolean): Promise<void> {
  byHand = manual && (looking === null || byHand)
  looking ??= look().finally(() => (looking = null))
  return looking
}

async function look(): Promise<void> {
  if (onAndroid) return githubFallbackCheck()
  const store = useUpdateStore.getState()
  try {
    const { invoke } = await import("@tauri-apps/api/core")
    const { Update } = await import("@tauri-apps/plugin-updater")
    const found = await invoke<ConstructorParameters<typeof Update>[0] | null>("look_for_update")
    if (found) {
      const update = new Update(found)
      // offered in two places, the start's toast and Settings: only one of them may start it
      const install = async () => {
        const { status } = useUpdateStore.getState()
        if (status === "downloading" || status === "installed") return
        store.setDownloading()
        toast("Downloading update…")
        try {
          // the shell gives up a look after 20 s; a slow line may need far longer for the file
          await update.downloadAndInstall(undefined, { timeout: 3_600_000 })
        } catch (e) {
          console.error("[Aurora] update:", e)
          store.setDownloadFailed()
          toast.error("The update did not get through. Try again from Settings.")
          return
        }
        store.setInstalled()
        toast("Update installed — restart Aurora to apply")
      }
      store.setAvailable(update.version, install)
      if (!byHand) showUpdateToast(update.version, install)
      return
    }
    // nothing was found — no update (or already latest)
    const { getVersion } = await import("@tauri-apps/api/app")
    store.setNewest(await getVersion())
  } catch {
    // Updater not available (Linux deb, no APPIMAGE) — try GitHub fallback
    await githubFallbackCheck()
  }
}

/** Parse "v1.2.3-rc.1+build" into numeric core + prerelease identifiers; null if not semver. */
function parseSemver(v: string): { core: number[]; pre: string[] } | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(v.trim())
  if (!m) return null
  return { core: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] ? m[4].split(".") : [] }
}

/** True only when `latest` is strictly newer than `current` (semver precedence). */
export function isNewerVersion(latest: string, current: string): boolean {
  const a = parseSemver(latest)
  const b = parseSemver(current)
  if (!a || !b) return false
  for (let i = 0; i < 3; i++) {
    if (a.core[i] !== b.core[i]) return a.core[i] > b.core[i]
  }
  if (a.pre.length === 0) return b.pre.length > 0 // release beats its prerelease
  if (b.pre.length === 0) return false
  for (let i = 0; i < Math.max(a.pre.length, b.pre.length); i++) {
    const x = a.pre[i]
    const y = b.pre[i]
    if (x === undefined) return false
    if (y === undefined) return true
    if (x === y) continue
    const xn = /^\d+$/.test(x)
    const yn = /^\d+$/.test(y)
    if (xn && yn) return Number(x) > Number(y)
    if (xn !== yn) return !xn
    return x > y
  }
  return false
}

/**
 * For a phone and an installed Linux package, which the updater cannot replace: compares with the newest release on
 * GitHub and opens it, on a phone the app's file. A release without one is none for a phone.
 */
async function githubFallbackCheck(): Promise<void> {
  const store = useUpdateStore.getState()
  try {
    const { getVersion } = await import("@tauri-apps/api/app")
    const current = await getVersion()

    const { data } = await api.get<{ data: { version: string; page: string; phone: string | null } }>("/update/newest")
    // Strip leading 'v' for comparison
    const latestClean = data.version.replace(/^v/, "")
    const currentClean = current.replace(/^v/, "")

    if (!latestClean) return store.setLookFailed()
    const file = onAndroid ? data.phone : data.page
    if (file && isNewerVersion(latestClean, currentClean)) {
      const install = async () => { await openUrl(file) }
      store.setAvailable(latestClean, install)
      if (!byHand) showUpdateToast(latestClean, install)
    } else {
      store.setNewest(current)
    }
  } catch {
    store.setLookFailed()
  }
}

/** When a look was, as the update row says it: "today at 7:02 AM". */
export function lookedWhen(at: number, now = new Date(), language?: string): string {
  const then = new Date(at)
  const time = clockTime(then, language)
  const midnight = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
  const days = Math.round((midnight(now) - midnight(then)) / 86_400_000)
  const day = days === 0 ? "today" : days === 1 ? "yesterday" : `on ${then.toLocaleDateString("en-US", { month: "short", day: "numeric" })}`
  return `${day} at ${time}`
}

function showUpdateToast(version: string, onInstall: () => void) {
  toast(`Aurora ${version} is available`, {
    duration: 10000,
    action: { label: onAndroid ? "Download" : "Install", onClick: onInstall },
  })
}

/**
 * One-shot startup check. Call once from App.tsx after mount.
 * Delays 4s to avoid competing with cold-start I/O.
 */
export function scheduleStartupUpdateCheck(): void {
  if (startupCheckDone) return
  startupCheckDone = true
  setTimeout(() => {
    void checkForUpdates(false)
  }, 4_000)
}
