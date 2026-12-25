import { useRef, type ComponentProps } from "react"
import { useSteady } from "./useSteady"

/** A scrolling box of words without times. What is read stays where it is when `grown` comes in above it. */
export function SteadyBox({ lines, grown, ...box }: { lines: unknown; grown: unknown } & Omit<ComponentProps<"div">, "ref">) {
  const view = useRef<HTMLDivElement>(null)
  useSteady(view, "[data-line]", lines, grown)
  return <div ref={view} {...box} />
}
