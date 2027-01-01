import type { ComponentProps } from "react"
import { OUTSIDE, type Outside } from "@/lib/outside"

/** A link that opens in the browser. */
export function OutLink({ to, className = "underline underline-offset-2", ...rest }: { to: Outside } & Omit<ComponentProps<"a">, "href" | "target" | "rel">) {
  return <a {...rest} href={OUTSIDE[to]} target="_blank" rel="noopener noreferrer" className={className} />
}
