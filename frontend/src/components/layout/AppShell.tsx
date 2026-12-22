import type { ReactNode } from "react"
import { useEffect, useState } from "react"
import { Menu, X } from "lucide-react"
import { motion } from "motion/react"
import { NowPlaying } from '@/components/player/NowPlaying'
import { NightStage } from '@/night/NightStage'
import { useStage } from '@/night/stage'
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

  return (
    <>
      {/* The one scene behind everything */}
      <NightStage />

      {/* Mobile hamburger */}
      <button
        onClick={() => setSidebarOpen(true)}
        inert={lifted}
        className="night-behind fixed top-4 left-4 z-50 md:hidden h-9 w-9 rounded-md flex items-center justify-center text-[var(--aurora-text-secondary)] hover:text-[var(--aurora-text)] transition-colors duration-150 aurora-focus"
        style={{
          background: "var(--aurora-surface-bar)",
          backdropFilter: "blur(12px)",
          boxShadow: "inset 0 0 0 1px var(--aurora-rim)",
        }}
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
        className={`fixed inset-y-0 left-0 z-50 w-60 transform transition-transform duration-300 md:hidden ${
          sidebarOpen ? "translate-x-0" : "-translate-x-full"
        }`}
      >
        <button
          onClick={() => setSidebarOpen(false)}
          className="absolute top-4 right-3 z-10 h-7 w-7 rounded-md flex items-center justify-center text-[var(--aurora-text-secondary)] hover:text-[var(--aurora-text)] transition-colors duration-150 aurora-focus"
          aria-label="Close menu"
        >
          <X className="h-4 w-4" strokeWidth={1.5} />
        </button>
        <ErrorBoundary>{children.sidebar}</ErrorBoundary>
      </div>

      <motion.div className="relative z-10 grid grid-cols-1 md:grid-cols-[240px_1fr] grid-rows-[minmax(0,1fr)] h-screen overflow-hidden">
        {/* Desktop sidebar */}
        <motion.div layout="position" inert={lifted} className="night-behind night-sidebar hidden md:block overflow-y-auto aurora-keyline-right">
          <ErrorBoundary>{children.sidebar}</ErrorBoundary>
        </motion.div>
        <div data-scroll-main="" inert={lifted} className="night-behind night-main overflow-y-auto relative pt-14 md:pt-0">
          <div className="aurora-scrim-top" aria-hidden="true" />
          {children.main}
        </div>
        <div ref={dock} className="night-float"><ErrorBoundary>{children.playerBar}</ErrorBoundary></div>
      </motion.div>

      <NowPlaying />
    </>
  )
}
