const cache = new WeakMap<object, Set<number>>()

/** The ids in a queue. Every row asks on every player tick, so a long queue is read only once. */
export function queueIds(queue: ReadonlyArray<{ id: number }>): Set<number> {
  let ids = cache.get(queue)
  if (!ids) {
    ids = new Set(queue.map((s) => s.id))
    cache.set(queue, ids)
  }
  return ids
}
