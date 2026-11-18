import { useSettingsStore } from "@/stores/settingsStore"

/** Playback engine choice (built-in web engine or native). Desktop shell only. */
export function AudioEngineSection() {
  const audioEngine = useSettingsStore((s) => s.audioEngine)
  const setAudioEngine = useSettingsStore((s) => s.setAudioEngine)

  if (typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) return null

  const native = audioEngine === "native"

  return (
    <div className="px-5 py-4 border-t border-[var(--aurora-rim)] flex items-center justify-between">
      <div>
        <p className="text-[14px] text-[var(--aurora-text)] font-medium">Native engine (beta)</p>
        <p className="text-[12px] text-[var(--aurora-text-secondary)] mt-0.5">
          Plays FLAC and hi-res files the built-in engine cannot.
        </p>
      </div>
      <button
        onClick={() => setAudioEngine(native ? "web" : "native")}
        role="switch"
        aria-label="Native engine (beta)"
        aria-checked={native}
        className={`relative rounded-full transition-colors duration-200 flex-shrink-0 ${
          native ? "bg-[var(--aurora-accent-interactive)]" : "bg-white/[0.12]"
        }`}
        style={{ height: "22px", width: "40px" }}
      >
        <span
          className="absolute top-0.5 left-0.5 w-[18px] h-[18px] rounded-full bg-white shadow-sm transition-transform duration-200"
          style={{ transform: native ? "translateX(18px)" : "translateX(0)" }}
        />
      </button>
    </div>
  )
}
