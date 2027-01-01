/** The same for "Paper Boats", "Paper Boats (Live)" and "PAPER BOATS [Lyrics]": nobody wants the same song next. */
export function nameOf({ title }: { title: string }): string {
  const lower = title.toLowerCase()
  const bare = lower.replace(/[([][^)\]]*[)\]]/g, "").replace(/[^\p{L}\p{N}]+/gu, "")
  return bare || lower
}
