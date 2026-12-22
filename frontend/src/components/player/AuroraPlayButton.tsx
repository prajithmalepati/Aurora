import { Play, Pause } from 'lucide-react'

interface AuroraPlayButtonProps {
  variant: 'row'
  isPlaying: boolean
  isBuffering?: boolean
  disabled?: boolean
  onClick: (e: React.MouseEvent) => void
  ariaLabel?: string
}

export function AuroraPlayButton({
  isPlaying,
  isBuffering = false,
  disabled = false,
  onClick,
  ariaLabel,
}: AuroraPlayButtonProps) {
  // A plain circle; the consumer wraps it in an inset-0 flex overlay that centers it in the cell (avoids the
  // table-cell percentage-positioning bug).
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      className="glass-play-btn glass-play-btn--row w-9 h-9 disabled:opacity-40 disabled:pointer-events-none"
      aria-label={ariaLabel ?? (isPlaying ? 'Pause' : 'Play')}
      tabIndex={-1}
    >
      {isBuffering && (
        <span className="absolute inset-0 rounded-full pointer-events-none star-buffering" />
      )}
      <span className="glass-play-btn__icon">
        {isPlaying
          ? <Pause size={14} strokeWidth={1.5} />
          : <Play  size={14} strokeWidth={1.5} className="translate-x-[1px]" />
        }
      </span>
    </button>
  )
}
