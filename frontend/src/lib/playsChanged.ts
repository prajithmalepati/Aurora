/** Told whenever the server has written down something heard: the History page listens. */
const listeners = new Set<() => void>()

export function playsChanged(): void {
  for (const listener of listeners) listener()
}

export function onPlaysChanged(listener: () => void): () => void {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}
