import { Music } from "lucide-react"
import { hasWords } from "@/lib/lyrics"

/** A line without words is shown as a note sign. */
export function LineWords({ line }: { line: string }) {
  if (hasWords(line)) return line
  return (
    <>
      <Music className="inline-block h-[1em] w-[1em] align-[-0.125em] opacity-70" aria-hidden="true" />
      <span className="sr-only">Music</span>
    </>
  )
}
