/**
 * playbackErrorHints.ts — User-facing error copy for audio playback failures.
 *
 * Extracted from useAudioPlayer so it can be tested in isolation (no store
 * or browser API dependencies) and grepped for copy compliance.
 *
 * CRITICAL: These strings must never reference "browser", "WebView", or
 * "HTML5". Aurora is a desktop app — the audio engine is the relevant concept.
 */

/** Descriptive hint for a media error code, appended to a toast message.
 *  @param code  — HTML MediaError.code (1–4) or null
 *  @param format — file extension or codec hint (e.g. "flac", "mp3")
 *  @param context — whether this is a load-time or play-time error
 *  @param bothFailed — whether the web and the native engine both refused it
 */
export function buildPlaybackErrorHint(
  code: number | null,
  format: string,
  context: "load" | "play",
  bothFailed = false,
): string {
  const fmt = format.toUpperCase()
  if (code === 4) {
    return bothFailed
      ? ` — ${fmt} is not supported by Aurora's audio engine yet`
      : ` — ${fmt} could not be played`
  }
  if (code === 3) {
    return context === "load"
      ? ` — ${fmt} could not be decoded`
      : ` — ${fmt} failed to decode`
  }
  if (code === 2 && context === "load") {
    return " — network error"
  }
  return ""
}

/** For a song whose file the backend cannot open. */
export function missingFileHint(filePath: string): string {
  const folder = filePath.slice(0, Math.max(filePath.lastIndexOf("/"), filePath.lastIndexOf("\\")))
  return ` — the file is missing or cannot be opened in ${folder}`
}
