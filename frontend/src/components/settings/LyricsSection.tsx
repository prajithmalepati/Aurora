import { useSettingsStore } from "@/stores/settingsStore"

/** Lyrics sources and the opt-in online lookup. Toggle row borrows AudioEngineSection's markup. */
export function LyricsSection() {
  const on = useSettingsStore((s) => s.lyricsOnlineLookup)
  const setOn = useSettingsStore((s) => s.setLyricsOnlineLookup)

  return (
    <div className="px-5 py-4 border-t border-[var(--aurora-rim)] flex items-center justify-between gap-4">
      <div>
        <p className="text-[14px] text-[var(--aurora-text)] font-medium">Look up lyrics online</p>
        <p className="text-[12px] text-[var(--aurora-text-secondary)] mt-0.5">
          Sends the title, artist, album and duration to lrclib.net. Off by default; lyrics in .lrc files and tags are always read locally.
        </p>
      </div>
      <button
        onClick={() => setOn(!on)}
        role="switch"
        aria-label="Look up lyrics online"
        aria-checked={on}
        className={`relative rounded-full transition-colors duration-200 flex-shrink-0 ${
          on ? "bg-[var(--aurora-accent-interactive)]" : "bg-white/[0.12]"
        }`}
        style={{ height: "22px", width: "40px" }}
      >
        <span
          className="absolute top-0.5 left-0.5 w-[18px] h-[18px] rounded-full bg-white shadow-sm transition-transform duration-200"
          style={{ transform: on ? "translateX(18px)" : "translateX(0)" }}
        />
      </button>
    </div>
  )
}
