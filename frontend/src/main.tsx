import './index.css'
import './phone.css'
import { onAndroid } from '@/lib/android'
import { followWindow, installAndroid } from '@/lib/androidWindow'
import { markPhone } from '@/lib/phone'
import { waitForSidecar } from '@/lib/sidecarEvents'
import { start } from '@/start'

if (onAndroid) {
  installAndroid()
  followWindow()
}
markPhone(document.documentElement)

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

// The window is there before the server is. Nothing asks the server until it
// answers; index.html shows the sky meanwhile. Outside the desktop app this is at
// once, still before the page's load event, which the browser checks rely on.
void waitForSidecar().then(start)
