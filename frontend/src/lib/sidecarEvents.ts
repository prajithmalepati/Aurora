/**
 * Keeps window.__AURORA_BASE_URL__ in step with the desktop shell's sidecar.
 *
 * The shell restarts the backend on a fresh port after a crash and emits
 * `sidecar-restarted` { port }. The window's init script still carries the
 * port of the first start, so on load we also ask the shell for the current
 * port (`sidecar_endpoint`). The token never changes. No-op outside Tauri.
 */
type AuroraWindow = Window & { __AURORA_BASE_URL__?: string; __TAURI_INTERNALS__?: unknown }

function applyPort(port: number): void {
  ;(window as AuroraWindow).__AURORA_BASE_URL__ = `http://127.0.0.1:${port}`
}

export function installSidecarEvents(): void {
  if (typeof window === "undefined" || !(window as AuroraWindow).__TAURI_INTERNALS__) return
  void (async () => {
    try {
      const [{ listen }, { invoke }] = await Promise.all([
        import("@tauri-apps/api/event"),
        import("@tauri-apps/api/core"),
      ])
      await listen<{ port: number }>("sidecar-restarted", (e) => applyPort(e.payload.port))
      const port = await invoke<number>("sidecar_endpoint")
      if (port > 0) applyPort(port)
    } catch {
      // Shell without these hooks: keep the init-script values.
    }
  })()
}

installSidecarEvents()
