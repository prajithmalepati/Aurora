import { useState, type CSSProperties, type ReactNode } from "react"
import { coverStateFor, showsFallback, type CoverState } from "./coverImageState"

interface CoverImageProps {
  src: string | null | undefined
  alt: string
  className?: string
  style?: CSSProperties
  loading?: "lazy" | "eager"
  /** Shown when there is no source or the image fails to load. */
  fallback: ReactNode
}

export function CoverImage({ src, alt, className, style, loading, fallback }: CoverImageProps) {
  const [state, setState] = useState<CoverState>({ src: src || null, failed: false })
  const current = coverStateFor(state, src || null)
  if (current !== state) setState(current)

  if (showsFallback(current)) return <>{fallback}</>
  return (
    <img
      key={current.src}
      src={current.src!}
      alt={alt}
      className={className}
      style={style}
      loading={loading}
      fetchPriority="low"
      onError={() => setState({ src: current.src, failed: true })}
    />
  )
}
