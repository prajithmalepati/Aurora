/** An example of a music folder, as `navigator.platform` would have it written. */
export function musicFolderExample(platform: string): string {
  if (platform.startsWith("Win")) return "C:\\Users\\you\\Music"
  return platform.startsWith("Mac") ? "/Users/you/Music" : "/home/you/Music"
}
