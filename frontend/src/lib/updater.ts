import { toast } from "@/lib/toast"
import { openUrl } from "@tauri-apps/plugin-opener"
import { useUpdateStore } from "@/stores/updateStore"

let startupCheckDone = false
let looking: Promise<void> | null = null
/** only the Settings button has asked for the look under way */
let byHand = true

/**
 * Check for app updates. Tries the native Tauri updater first;
 * on Linux deb installs (no APPIMAGE env), falls back to a
 * GitHub API version comparison.
 *
 * @param manual  true when triggered from the Settings button, whose row says what came of it: no toast then
 */
export function checkForUpdates(manual: boolean): Promise<void> {
  byHand = manual && (looking === null || byHand)
  looking ??= look().finally(() => (looking = null))
  return looking
}

async function look(): Promise<void> {
  const store = useUpdateStore.getState()
  try {
    const { check } = await import("@tauri-apps/plugin-updater")
    const update = await check({ timeout: 15_000 })
    if (update) {
      // offered in two places, the start's toast and Settings: only one of them may start it
      const install = async () => {
        const { status } = useUpdateStore.getState()
        if (status === "downloading" || status === "installed") return
        store.setDownloading()
        toast("Downloading update…")
        try {
          // else the plugin gives the download the look's time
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
    // check() returned null — no update (or already latest)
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
 * Linux deb fallback: compare running version against latest GitHub release.
 */
async function githubFallbackCheck(): Promise<void> {
  const store = useUpdateStore.getState()
  try {
    const { getVersion } = await import("@tauri-apps/api/app")
    const current = await getVersion()

    const resp = await fetch(
      "https://api.github.com/repos/prajithmalepati/Aurora/releases/latest",
      { signal: AbortSignal.timeout(15_000) },
    )
    if (!resp.ok) return store.setLookFailed()

    const data = await resp.json()
    const latest: string = data.tag_name ?? ""
    // Strip leading 'v' for comparison
    const latestClean = latest.replace(/^v/, "")
    const currentClean = current.replace(/^v/, "")

    if (!latestClean) return store.setLookFailed()
    if (isNewerVersion(latestClean, currentClean)) {
      const htmlUrl: string = data.html_url ?? ""
      const install = async () => { await openUrl(htmlUrl) }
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
export function lookedWhen(at: number, now = new Date()): string {
  const then = new Date(at)
  const time = then.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })
  const midnight = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
  const days = Math.round((midnight(now) - midnight(then)) / 86_400_000)
  const day = days === 0 ? "today" : days === 1 ? "yesterday" : `on ${then.toLocaleDateString("en-US", { month: "short", day: "numeric" })}`
  return `${day} at ${time}`
}

function showUpdateToast(version: string, onInstall: () => void) {
  toast(`Aurora ${version} is available`, {
    duration: 10000,
    action: { label: "Install", onClick: onInstall },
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
    checkForUpdates(false)
  }, 4_000)
}
