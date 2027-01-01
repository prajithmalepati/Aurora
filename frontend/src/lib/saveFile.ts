import { invoke } from "@tauri-apps/api/core"
import { onAndroid, PLUGIN } from "./android"

/** Hands a file to the listener: the window asks where it goes, or puts it into Downloads. False when they want none after all. */
export async function saveFile(name: string, content: Blob): Promise<boolean> {
  if (onAndroid) return saveOnAndroid(name, content)
  const url = URL.createObjectURL(content)
  const a = Object.assign(document.createElement("a"), { href: url, download: name })
  document.body.append(a)
  a.click()
  a.remove()
  URL.revokeObjectURL(url)
  return true
}

/** The window of a phone saves nothing itself: Android asks for the place. */
async function saveOnAndroid(name: string, content: Blob): Promise<boolean> {
  const bytes = await new Promise<string>((done, fail) => {
    const reader = new FileReader()
    reader.onload = () => done((reader.result as string).split(",")[1] ?? "")
    reader.onerror = () => fail(reader.error ?? new Error("The file could not be read"))
    reader.readAsDataURL(content)
  })
  // Android writes the ending of a type behind a name that has another: only for these two does it know the right one
  const type = /\.(json|png)$/.test(name) ? content.type.split(";")[0] : "application/octet-stream"
  try {
    return (await invoke<{ saved: boolean }>(`${PLUGIN}save_file`, { name, type, content: bytes })).saved
  } catch (e) {
    // the phone's half answers with a plain object
    throw new Error((e as { message?: string } | null)?.message ?? String(e), { cause: e })
  }
}
