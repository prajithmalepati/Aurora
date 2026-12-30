/* What the window remembers. Storage can be full or refused: that must never stop what the listener asked for. */

export function store(key: string, value: string): void {
  try {
    localStorage.setItem(key, value)
  } catch {
    // it holds until Aurora is closed
  }
}

export function stored(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}
