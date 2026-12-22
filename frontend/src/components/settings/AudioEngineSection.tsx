import { Setting } from "@/components/settings/Setting"
import { useSettingsStore } from "@/stores/settingsStore"

/** Playback engine choice (built-in web engine or native). Desktop shell only. */
export function AudioEngineSection() {
  const audioEngine = useSettingsStore((s) => s.audioEngine)
  const setAudioEngine = useSettingsStore((s) => s.setAudioEngine)

  if (typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) return null

  const native = audioEngine === "native"

  return (
    <Setting name="engine" title="Native engine" className="px-5 py-4 border-t border-[var(--hair)] flex items-center justify-between">
      <div>
        <p className="text-[14px] text-[var(--text)] font-medium">Native engine (beta)</p>
        <p className="text-[13px] text-[var(--text-2)] mt-0.5">
          Plays FLAC and hi-res files the built-in engine cannot.
        </p>
      </div>
      <button
        role="switch"
        aria-checked={native}
        aria-label="Native engine (beta)"
        onClick={() => setAudioEngine(native ? "web" : "native")}
        className="switch"
      />
    </Setting>
  )
}
