type Songs = { loading: boolean }
type SongsStore = {
  getState: () => Songs
  subscribe: (listener: (s: Songs) => void) => () => void
}

/**
 * Takes the start screen (index.html) away once the first songs are answered,
 * so that no empty library is seen for a moment. Never later than `atMost`.
 */
export function leaveBoot(songs: SongsStore, atMost = 5000): void {
  const boot = document.getElementById("boot")
  if (!boot) return
  let asked = songs.getState().loading
  let gone = false
  const leave = () => {
    if (gone) return
    gone = true
    stop()
    clearTimeout(late)
    // two frames: the answer is on screen under it by then
    requestAnimationFrame(() => requestAnimationFrame(() => boot.remove()))
  }
  const stop = songs.subscribe((s) => {
    if (s.loading) asked = true
    else if (asked) leave()
  })
  const late = setTimeout(leave, atMost)
}
