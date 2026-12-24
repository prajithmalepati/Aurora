import './index.css'
import { waitForSidecar } from '@/lib/sidecarEvents'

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

// The window is there before the server is. Nothing that might ask the server is
// loaded until it answers; index.html shows the sky meanwhile.
void waitForSidecar()
  .then(() => import('./start'))
  .then(({ start }) => start())
