import { useLayoutEffect, useState } from "react"
import { stage } from "@/night/appStage"
import { ScanDialog } from "@/components/scanner/ScanDialog"
import { AddSongDialog } from "@/components/songs/AddSongDialog"
import { KeyboardShortcutsOverlay } from "@/components/ui/KeyboardShortcutsOverlay"
import { useSongStore } from "@/stores/songStore"

const WELCOME_DISMISSED_KEY = "aurora-welcome-dismissed"

// eslint-disable-next-line react-refresh/only-export-components -- helper shared with sibling modules; splitting the file is out of scope
export function dismissWelcome() {
  localStorage.setItem(WELCOME_DISMISSED_KEY, "1")
}

// eslint-disable-next-line react-refresh/only-export-components -- helper shared with sibling modules; splitting the file is out of scope
export function resetWelcome() {
  localStorage.removeItem(WELCOME_DISMISSED_KEY)
}

// eslint-disable-next-line react-refresh/only-export-components -- helper shared with sibling modules; splitting the file is out of scope
export function isWelcomeDismissed(): boolean {
  return localStorage.getItem(WELCOME_DISMISSED_KEY) === "1"
}

/** Opens Settings at "Online sources"; the view is loaded and drawn first. */
function openSources() {
  dismissWelcome()
  useSongStore.getState().setView({ kind: "settings" })
  let tries = 20
  const scroll = () => {
    const card = document.getElementById("sources")
    // a little later: the view first puts its own scroll position back
    if (card) setTimeout(() => card.scrollIntoView(), 150)
    else if (--tries > 0) setTimeout(scroll, 100)
  }
  setTimeout(scroll, 100)
}

export function WelcomeOverlay() {
  const [scanOpen, setScanOpen] = useState(false)
  const [addSongOpen, setAddSongOpen] = useState(false)
  const [shortcutsOpen, setShortcutsOpen] = useState(false)
  // nothing else to show yet: the whole window is the sky
  useLayoutEffect(() => {
    document.documentElement.toggleAttribute("data-first-start", true)
    stage.setVista(true)
    return () => {
      document.documentElement.toggleAttribute("data-first-start", false)
      stage.setVista(false)
    }
  }, [])

  return (
    <>
      <div className="first-start">
        <div className="welcome-in max-w-full">
          <h1>Aurora</h1>
          <p>Your music, on this computer.</p>
          <button onClick={() => setScanOpen(true)} className="btn-go first-go">
            Choose your music folder
          </button>
          <div className="first-more">
            <button onClick={() => setAddSongOpen(true)} className="btn-quiet btn-sm">
              Add one song
            </button>
            <button onClick={() => setShortcutsOpen(true)} className="btn-quiet btn-sm">
              Keyboard shortcuts
            </button>
            <button onClick={openSources} className="btn-quiet btn-sm">
              Add-ons and sources
            </button>
          </div>
        </div>
      </div>

      {/* Dialogs */}
      {/* the first songs are best seen as covers flying in */}
      <ScanDialog
        open={scanOpen}
        onOpenChange={setScanOpen}
        onScanComplete={() => useSongStore.getState().setView({ kind: "filter" })}
      />
      <AddSongDialog open={addSongOpen} onOpenChange={setAddSongOpen} />
      <KeyboardShortcutsOverlay open={shortcutsOpen} onOpenChange={setShortcutsOpen} />
    </>
  )
}
