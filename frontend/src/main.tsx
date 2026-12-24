import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import './phone.css'
import { markPhone } from '@/lib/phone'
import App from '@/App.tsx'
import { usePlayerStore } from '@/stores/playerStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { stage } from '@/night/appStage'
import '@/lib/sidecarEvents'
import { onAndroid } from '@/lib/android'
import { followWindow, installAndroid } from "@/lib/androidWindow"
import { installAssistant } from '@/lib/assistant'

if (onAndroid) {
  installAndroid()
  followWindow()
}

// Dev-only handle for the browser playback checks in frontend/e2e/.
if (import.meta.env.DEV) {
  (window as unknown as Record<string, unknown>).__auroraTest = {
    player: usePlayerStore,
    settings: useSettingsStore,
    stage,
  }
}

// Suppress the default browser context menu globally in production builds.
// Exempt editable targets so right-click → paste works in inputs/textareas.
// Components that need a custom menu (e.g. SongRow) render their own via React state.
if (import.meta.env.PROD) {
  document.addEventListener("contextmenu", (e) => {
    const tag = (e.target as HTMLElement).tagName
    const isEditable = tag === "INPUT" || tag === "TEXTAREA" || (e.target as HTMLElement).isContentEditable
    if (!isEditable) {
      e.preventDefault()
    }
  })
}

installAssistant()
markPhone(document.documentElement)

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
