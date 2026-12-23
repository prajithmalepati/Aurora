// Lets code outside PlayerBar (OS media controls) reach the player's seek path,
// which lives in the one useAudioPlayer instance mounted by PlayerBar.
let seekImpl: ((seconds: number) => void) | null = null

export function registerSeek(fn: ((seconds: number) => void) | null): void {
  seekImpl = fn
}

export function requestSeek(seconds: number): void {
  seekImpl?.(seconds)
}
