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

/** Ask for the right to read music, then for the folders that hold some. */
export async function androidMusicFolders(): Promise<Found[]> {
  // a refusal or a fault here must not leave the list waiting: it then shows what the phone lets it see
  const failed = (step: string) => (e: unknown) => console.warn(`[android] ${step}: ${JSON.stringify(e)} ${String(e)}`)
  // which rights there are to ask for depends on the Android version
  const access = await invoke<{ ask: string[] }>(`${PLUGIN}music_access`).catch(failed("access"))
  if (access) await invoke(`${PLUGIN}request_permissions`, { permissions: access.ask }).catch(failed("permission"))
  const list = await invoke<{ folders: Found[] }>(`${PLUGIN}music_folders`).catch(failed("folders"))
  return list?.folders ?? []
}
