/** Told whenever the server has written down something heard: the History page listens, and the pictures of the smart
 *  playlists that ask for it. */
let version = 0
const listeners = new Set<() => void>()

export const playsVersion = () => version

export function playsChanged(): void {
  version++
  for (const listener of listeners) listener()
}

export function onPlaysChanged(listener: () => void): () => void {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}
