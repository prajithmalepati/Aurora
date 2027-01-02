import { Input } from "@/components/ui/input"
import type { PlaylistMode } from "@/lib/playlistMode"

const LABELS: [PlaylistMode, string][] = [
  ["none", "None"],
  ["one", "One playlist"],
  ["folders", "One per folder"],
]

interface PlaylistChoiceProps {
  mode: PlaylistMode
  /** Folders that directly hold songs; null while unknown. */
  folders: number | null
  name: string
  disabled: boolean
  onMode: (mode: PlaylistMode) => void
  onName: (name: string) => void
}

export function PlaylistChoice({ mode, folders, name, disabled, onMode, onName }: PlaylistChoiceProps) {
  return (
    <fieldset className="space-y-2" disabled={disabled}>
      <legend className="mb-2 text-[13px] font-medium">Playlists</legend>
      <div className="flex flex-wrap items-center gap-2">
        {LABELS.map(([value, label]) => (
          <label key={value} className="chip choice" data-on={mode === value || undefined}>
            <input
              type="radio"
              name="scan-playlists"
              checked={mode === value}
              onChange={() => onMode(value)}
              className="sr-only"
            />
            {label}
          </label>
        ))}
      </div>
      {mode === "folders" && folders !== null && (
        <p className="text-[13px] text-[var(--text-2)] tabular-nums">
          {folders === 1 ? "1 folder holds songs" : `${folders} folders hold songs`}
        </p>
      )}
      {mode === "one" && (
        <Input
          type="text"
          aria-label="Playlist name"
          placeholder="Playlist name"
          value={name}
          onChange={(e) => onName(e.target.value)}
        />
      )}
    </fieldset>
  )
}
