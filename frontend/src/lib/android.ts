/* Whether this is a phone, and asking it for the music. Read all over the app: it brings nothing else with it. */
import { invoke } from "@tauri-apps/api/core"

export const onAndroid =
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in window && /Android/.test(navigator.userAgent)

export const PLUGIN = "plugin:aurora-mobile|"

/** What Aurora runs on, for the words on screen: "this phone", "a new phone". */
export const device = onAndroid ? "phone" : "computer"

/** A folder that holds songs, as Android's own list has it. */
export interface Found {
  path: string
  songs: number
}

export interface Music {
  folders: Found[]
  /** Whether Aurora may see the music: "asked" was refused and can be asked again, "never" only changes in Android's
   *  own settings. */
  access: "given" | "asked" | "never"
}

/** Aurora's page in Android's settings, where its rights are. */
export const openAppSettings = () => void invoke(`${PLUGIN}app_settings`).catch((e: unknown) => console.warn(`[android] settings: ${String(e)}`))

/** Ask for the right to read music, then for the folders that hold some. */
export async function androidMusicFolders(): Promise<Music> {
  // a refusal or a fault here must not leave the list waiting: it then shows what the phone lets it see
  const failed = (step: string) => (e: unknown) => console.warn(`[android] ${step}: ${JSON.stringify(e)} ${String(e)}`)
  // which right there is to ask for depends on the Android version
  const right = await invoke<{ ask: string }>(`${PLUGIN}music_access`).catch(failed("access"))
  const answers = right && (await invoke<Record<string, string>>(`${PLUGIN}request_permissions`, { permissions: [right.ask] }).catch(failed("permission")))
  const answer = right && answers?.[right.ask]
  const list = await invoke<{ folders: Found[] }>(`${PLUGIN}music_folders`).catch(failed("folders"))
  return { folders: list?.folders ?? [], access: !answer || answer === "granted" ? "given" : answer === "denied" ? "never" : "asked" }
}
