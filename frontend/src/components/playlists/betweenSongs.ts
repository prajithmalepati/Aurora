/* "Between songs" of one playlist: as in Settings (all null), its own length and shape, or no fade. */
import type { CrossfadeCurve } from "@/stores/settingsStore"
import type { Playlist } from "@/types"

export type FadeMode = "settings" | "own" | "none"
export interface FadeDraft { mode: FadeMode; seconds: number; curve: CrossfadeCurve }
type Stored = Pick<Playlist, "crossfade_enabled" | "crossfade_duration_s" | "crossfade_curve">
interface Settings { enabled: boolean; duration: number; curve: CrossfadeCurve }

export function fadeDraft(playlist: Stored, settings: Settings): FadeDraft {
  const on = playlist.crossfade_enabled
  return {
    mode: on === null || on === undefined ? "settings" : on === 1 ? "own" : "none",
    seconds: Math.max(1, Math.min(12, Math.round(playlist.crossfade_duration_s ?? settings.duration))),
    curve: playlist.crossfade_curve ?? settings.curve,
  }
}

/** What a save says about the fade: nothing at all when it was left as it was. */
export function fadePatch(was: FadeDraft, now: FadeDraft): Partial<Stored> {
  if (was.mode === now.mode && (now.mode !== "own" || (was.seconds === now.seconds && was.curve === now.curve))) return {}
  const own = now.mode === "own"
  return {
    crossfade_enabled: now.mode === "settings" ? null : own ? 1 : 0,
    crossfade_duration_s: own ? now.seconds : null,
    crossfade_curve: own ? now.curve : null,
  }
}

export function fadeWords(playlist: Stored, settings: Settings): string {
  const { mode, seconds } = fadeDraft(playlist, settings)
  const fades = mode === "own" || (mode === "settings" && settings.enabled)
  return fades ? `Fade ${seconds} s` : "No fade"
}
