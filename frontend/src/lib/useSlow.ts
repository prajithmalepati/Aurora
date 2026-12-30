import { useEffect, useState } from "react"

/** True once `busy` has lasted longer than `after` ms: a quick answer should not flash a placeholder. */
export function useSlow(busy: boolean, after: number): boolean {
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    if (!busy) return
    const timer = setTimeout(() => setSlow(true), after)
    return () => {
      clearTimeout(timer)
      setSlow(false)
    }
  }, [busy, after])
  return busy && slow
}
