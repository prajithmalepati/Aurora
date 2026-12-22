/** The folder a file is in, written as the folder tree writes it. */
export function folderOf(file: string): string | null {
  const path = file.replace(/\\/g, "/").replace(/^\/\/\?\//, "")
  const whole = path.startsWith("/") ? path : `/${path}`
  const folder = whole.slice(0, whole.lastIndexOf("/"))
  return folder || null
}
