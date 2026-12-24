import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from '@/App.tsx'
import { usePlayerStore } from '@/stores/playerStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { useSongStore } from '@/stores/songStore'
import { stage } from '@/night/appStage'
import { installAssistant } from '@/lib/assistant'
import { leaveBoot } from '@/lib/leaveBoot'

/** The app itself. Loaded by main.tsx once the server answers. */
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

  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  )
  leaveBoot(useSongStore)
}
