/* Questions that YouTube answers after many seconds. The browser has six connections to the server and a song needs one of
   them, so only a few of these are on their way at once and the others wait here. */
const MOST = 2

const waiting: (() => void)[] = []
let underway = 0

function next(): void {
  while (underway < MOST && waiting.length) {
    underway++
    waiting.shift()!()
  }
}

/** Asks when it is its turn. `first`: before all that wait. */
export function slowly<T>(ask: () => Promise<T>, { first = false } = {}): Promise<T> {
  return new Promise<T>((done, failed) => {
    const go = () => void ask().then(done, failed).finally(() => {
      underway--
      next()
    })
    if (first) waiting.unshift(go)
    else waiting.push(go)
    next()
  })
}
