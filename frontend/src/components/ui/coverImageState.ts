export interface CoverState {
  src: string | null
  failed: boolean
}

/** A new source gets a fresh chance to load; the same source keeps its result. */
export function coverStateFor(state: CoverState, src: string | null): CoverState {
  return state.src === src ? state : { src, failed: false }
}

export function showsFallback(state: CoverState): boolean {
  return !state.src || state.failed
}
