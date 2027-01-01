/* When the library index is out of date. No imports, so that the API layer can say so. */
let version = 0
const listeners = new Set<() => void>()

export const libraryVersion = () => version

export function libraryChanged(): void {
  version++
  for (const listener of listeners) listener()
}

export function onLibraryChange(listener: () => void): () => void {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

/** Writes that change songs, tags or playlists. Asking for songs by id and looking at a list from
 *  elsewhere are only reads, that a song was heard is told by `playsChanged`, and no view shows its words. */
const WRITES = /^\/(songs(?!\/by-ids|\/\d+\/(?:played|ahead|lyrics))|tags(?!\/import\?dry_run)|playlists(?!\/look\/)|folders\/playlists|watch\/\d+\/scan|addons\/)/

export const changesLibrary = (method: string, path: string) => method !== "GET" && WRITES.test(path)
