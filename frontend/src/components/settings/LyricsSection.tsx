import { Setting } from "@/components/settings/Setting"
import { useSettingsStore } from "@/stores/settingsStore"

/** Lyrics sources and the opt-in online lookup. Toggle row borrows AudioEngineSection's markup. */
export function LyricsSection() {
  const on = useSettingsStore((s) => s.lyricsOnlineLookup)
  const setOn = useSettingsStore((s) => s.setLyricsOnlineLookup)

  return (
    <Setting name="lyrics" title="Look up lyrics online" className="px-5 py-4 border-t border-[var(--hair)] flex items-center justify-between gap-4">
      <div>
        <p className="text-[14px] text-[var(--text)] font-medium">Look up lyrics online</p>
        <p className="text-[13px] text-[var(--text-2)] mt-0.5">
          Sends the title, artist, album and duration to lrclib.net. Off by default; lyrics in .lrc files and tags are always read locally.
        </p>
      </div>
      <button
        role="switch"
        aria-checked={on}
        aria-label="Look up lyrics online"
        onClick={() => setOn(!on)}
        className="switch"
      />
    </Setting>
  )
}
