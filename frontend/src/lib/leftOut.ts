/** What to say after saving a playlist: an M3U file is a list of paths, so a song without a file is not in it. */
export function leftOutOfList(format: "m3u" | "m3u8" | "json", songs: { file_path?: string | null }[]): string | null {
  const left = format === "json" ? 0 : songs.filter((s) => !s.file_path).length
  if (!left) return null
  return left === 1
    ? "1 song is not in the file: it has no file on this computer"
    : `${left} songs are not in the file: they have no file on this computer`
}
