import type { ReactNode } from "react"
import { useEffect, useRef, useState } from "react"
import { Menu, X } from "lucide-react"
import { NowPlaying } from '@/components/player/NowPlaying'
import { NightStage } from '@/night/NightStage'
import { useStage } from '@/night/stage'
import { stage } from '@/night/appStage'
import { ErrorBoundary } from '@/components/ui/ErrorBoundary'

interface AppShellProps {
  children: {
    sidebar: ReactNode
    main: ReactNode
    playerBar: ReactNode
  }
}

/** The player bar floats over the views, which keep clear of it by its height. */
function useDockHeight() {
  const [dock, setDock] = useState<HTMLElement | null>(null)
  useEffect(() => {
    if (!dock) return
    const observer = new ResizeObserver(() => {
      document.documentElement.style.setProperty("--night-dock", `${dock.offsetHeight}px`)
    })
    observer.observe(dock)
    return () => observer.disconnect()
  }, [dock])
  return setDock
}

export function AppShell({ children }: AppShellProps) {
  const [sidebarOpen, setSidebarOpen] = useState(false)
  // what is behind Now Playing cannot be reached while it is open
  const lifted = useStage((s) => s.lifted)
  const dock = useDockHeight()
  const side = useRef<HTMLDivElement>(null)
  useEffect(() => {
    stage.setGlass("side", side.current, { r: 26, frost: 5 })
    return () => stage.setGlass("side", null)
  }, [])

  return (
    <>
      {/* The one scene behind everything */}
      <NightStage />

      {/* Mobile hamburger */}
      <button
        onClick={() => setSidebarOpen(true)}
        inert={lifted}
        className="night-behind btn-sec btn-icon !fixed top-3 left-4 z-50 md:!hidden"
        aria-label="Open menu"
      >
        <Menu className="h-4 w-4" strokeWidth={1.5} />
      </button>

      {/* Mobile overlay */}
      {sidebarOpen && (
        <div
          className="fixed inset-0 z-40 bg-black/60 md:hidden"
          onClick={() => setSidebarOpen(false)}
          aria-hidden="true"
        />
      )}

      {/* Mobile sidebar drawer */}
      <div
        inert={lifted}
        className={`fixed inset-y-0 left-0 z-50 w-60 bg-[var(--panel)] transform transition-transform duration-300 md:hidden ${
          sidebarOpen ? "translate-x-0" : "-translate-x-full"
        }`}
      >
        <button
          onClick={() => setSidebarOpen(false)}
          className="btn-quiet btn-icon !absolute top-5 right-3 z-10"
          aria-label="Close menu"
        >
          <X className="h-4 w-4" strokeWidth={1.5} />
        </button>
        <ErrorBoundary>{children.sidebar}</ErrorBoundary>
      </div>

      <div className="relative z-10 grid grid-cols-1 md:grid-cols-[252px_1fr] grid-rows-[minmax(0,1fr)] h-screen overflow-hidden">
        {/* Desktop sidebar */}
        <div ref={side} inert={lifted} className="night-behind night-sidebar hidden md:block overflow-y-auto">
          <ErrorBoundary>{children.sidebar}</ErrorBoundary>
        </div>
        <div
          data-scroll-main=""
          onScroll={(e) => e.currentTarget.toggleAttribute("data-scrolled", e.currentTarget.scrollTop > 150)}
          inert={lifted}
          className="night-behind night-main overflow-auto relative pt-14 md:pt-0">
          {children.main}
        </div>
        <div ref={dock} className="night-float"><ErrorBoundary>{children.playerBar}</ErrorBoundary></div>
      </div>

      <NowPlaying />
    </>
  )
}
