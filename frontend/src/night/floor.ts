/* The covers lying on the ground in Now Playing: a ring of rows that comes toward the camera. A row that has passed
   behind the camera moves to the back, where the fog hides it, and there takes new covers from a shuffled bag. While
   the floor can be seen, a row's covers never change: the floor has picture layers of its own, and one is written
   again only when no row uses it. */
export const COLS = 64
export const CELL = 128
/** enough for the far edge to stand where the fog leaves less than 2 % of a cover */
export const ROWS = 72
/** how far behind the camera's ground point the nearest row may get before it goes to the back */
export const NEAR = -1280
export const DEPTH = ROWS * CELL
/** pictures the floor can show at once */
export const FLOOR_LAYERS = 256
/** floats per tile: x, y, size, lift, visibility, layer, glow, seed */
export const STRIDE = 8

/** the distance of a row's near corner from NEAR, after the floor has rolled `roll` units */
export const rowPlace = (row: number, roll: number) => (((row * CELL - roll) % DEPTH) + DEPTH) % DEPTH

export class Floor {
  readonly data = new Float32Array(ROWS * COLS * STRIDE)
  private random: () => number
  /** the picture each layer holds */
  private held: (string | null)[] = Array.from({ length: FLOOR_LAYERS }, () => null)
  /** tiles that show each layer */
  private uses = new Uint32Array(FLOOR_LAYERS)
  /** layers whose picture belongs to the covers of now */
  private current: number[] = []
  private bag: number[] = []
  /** how many times each row has gone round, or NaN while it has no covers */
  private laps = new Float64Array(ROWS).fill(NaN)

  constructor(random: () => number = Math.random) {
    this.random = random
  }

  /** some row has covers to draw */
  get filled(): boolean {
    return this.laps.some((l) => !Number.isNaN(l))
  }

  /** this picture can lie on the ground without being copied again */
  has(picture: string): boolean {
    return this.held.includes(picture)
  }

  /** Forget every picture and row: the graphics context is new. */
  reset(): void {
    this.held.fill(null)
    this.current = []
    this.clearRows()
  }

  /** The pictures there are to show now. Returns those to be copied into floor layers. Out of sight the whole floor
   *  is dealt anew; in sight only rows that go round take the new covers. */
  offer(pictures: string[], inSight: boolean): { picture: string; layer: number }[] {
    if (!inSight) this.clearRows()
    const wanted = new Set(pictures)
    this.current = []
    const has = new Set<string>()
    this.held.forEach((picture, layer) => {
      if (picture !== null && wanted.has(picture)) {
        this.current.push(layer)
        has.add(picture)
      }
    })
    const missing = this.shuffle(pictures.filter((p) => !has.has(p)))
    // empty layers first, then those whose cover has left
    const free = this.held
      .map((picture, layer) => ({ picture, layer }))
      .filter(({ picture, layer }) => !this.uses[layer] && (picture === null || !wanted.has(picture)))
      .sort((a, b) => Number(a.picture !== null) - Number(b.picture !== null))
    const copies = free.slice(0, missing.length).map(({ layer }, i) => ({ picture: missing[i], layer }))
    for (const { picture, layer } of copies) {
      this.held[layer] = picture
      this.current.push(layer)
    }
    this.bag = []
    return copies
  }

  /** Another picture takes the layer of `was`, on every tile that shows it. Returns the layer, or -1 without one. */
  swap(was: string, picture: string): number {
    const layer = this.held.includes(picture) ? -1 : this.held.indexOf(was)
    if (layer >= 0) this.held[layer] = picture
    return layer
  }

  /** Deal the rows that need it after rolling `roll` units. Returns which changed. */
  turn(roll: number): number[] {
    const changed: number[] = []
    if (!this.current.length) return changed
    for (let row = 0; row < ROWS; row++) {
      // a row goes round when the floor has rolled past where it lay
      const lap = Math.ceil((roll - row * CELL) / DEPTH)
      if (this.laps[row] === lap) continue
      this.deal(row)
      this.laps[row] = lap
      changed.push(row)
    }
    return changed
  }

  row(row: number): Float32Array {
    return this.data.subarray(row * COLS * STRIDE, (row + 1) * COLS * STRIDE)
  }

  private clearRows(): void {
    this.laps.fill(NaN)
    this.uses.fill(0)
    this.data.fill(0)
    this.bag = []
  }

  private deal(row: number): void {
    const data = this.row(row)
    const used = !Number.isNaN(this.laps[row])
    let left = -1
    for (let col = 0; col < COLS; col++) {
      if (used) this.uses[data[col * STRIDE + 5]]--
      left = this.draw(left)
      this.uses[left]++
      data.set([col * CELL, row * CELL, CELL - 11, 0, 1, left, 0, ((col * 37 + row * 17) % 100) / 100], col * STRIDE)
    }
  }

  /** the next cover of the bag, not the same as the one beside it where there is a choice */
  private draw(beside: number): number {
    if (!this.bag.length) this.bag = this.shuffle([...this.current])
    const last = this.bag.length - 1
    if (this.bag[last] === beside && last > 0) [this.bag[last], this.bag[0]] = [this.bag[0], this.bag[last]]
    return this.bag.pop()!
  }

  private shuffle<T>(list: T[]): T[] {
    for (let i = list.length - 1; i > 0; i--) {
      const j = Math.floor(this.random() * (i + 1))
      ;[list[i], list[j]] = [list[j], list[i]]
    }
    return list
  }
}
