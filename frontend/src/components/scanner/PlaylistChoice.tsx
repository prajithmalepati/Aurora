import { Input } from "@/components/ui/input"
import type { PlaylistMode } from "./playlistMode"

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
      {LABELS.map(([value, label]) => (
        <label key={value} className="flex items-center gap-2 cursor-pointer select-none text-[13px] text-[var(--text-2)]">
          <input
            type="radio"
            name="scan-playlists"
            checked={mode === value}
            onChange={() => onMode(value)}
            className="w-3.5 h-3.5 accent-[var(--night-lit)]"
          />
          {label}
          {value === "folders" && folders !== null && (
            <span className="text-[var(--text-3)] tabular-nums">
              {folders === 1 ? "1 folder holds songs" : `${folders} folders hold songs`}
            </span>
          )}
        </label>
      ))}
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
