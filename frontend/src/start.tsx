import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from '@/App.tsx'
import { followWatchedFolders } from '@/stores/importStore'
import { usePlayerStore } from '@/stores/playerStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { useSongStore } from '@/stores/songStore'
import { stage } from '@/night/appStage'
import { installAssistant } from '@/lib/assistant'
import { installToolDoor } from '@/lib/toolDoor'
import { leaveBoot } from '@/lib/leaveBoot'
import { warmUp } from '@/lib/warmUp'

/** Shows the app. Called by main.tsx once the server answers. */
export function start(): void {
  // Dev-only handle for the browser playback checks in frontend/e2e/.
  if (import.meta.env.DEV) {
    (window as unknown as Record<string, unknown>).__auroraTest = {
      player: usePlayerStore,
      settings: useSettingsStore,
      stage,
    }
  }

  installAssistant()
  installToolDoor()
  followWatchedFolders()

  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  )
  // only the desktop app has a wait to cover
  if ('__TAURI_INTERNALS__' in window) leaveBoot(useSongStore, () => void warmUp())
  else document.getElementById('boot')?.remove()
}
