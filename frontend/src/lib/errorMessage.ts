/** Narrow an unknown caught value to a displayable message. */
export function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}
