import { X } from "lucide-react"

interface TagChipProps {
  name: string
  onRemove?: () => void
  onClick?: () => void
}

export function TagChip({ name, onRemove, onClick }: TagChipProps) {
  const handleClick = (e: React.MouseEvent) => {
    e.stopPropagation()
    onClick?.()
  }

  const handleRemove = (e: React.MouseEvent) => {
    e.stopPropagation()
    onRemove?.()
  }

  const chipContent = (
    <span
      onClick={onClick ? handleClick : undefined}
      title={onClick ? "Filter by this tag" : undefined}
      className={`chip min-w-0 text-[var(--text-2)] ${
        onClick
          ? "cursor-pointer hover:text-[var(--text)] hover:scale-[1.03]"
          : "cursor-default"
      }`}
    >
      <span className="max-w-[120px] truncate">{name}</span>
    </span>
  )

  if (onRemove) {
    return (
      <div className="inline-flex items-center gap-1">
        {chipContent}
        <button
          onClick={handleRemove}
          className="text-[var(--text-3)] hover:text-[var(--danger)] transition-colors duration-150"
          aria-label={`Remove tag ${name}`}
        >
          <X className="h-3 w-3" />
        </button>
      </div>
    )
  }

  return chipContent
}
