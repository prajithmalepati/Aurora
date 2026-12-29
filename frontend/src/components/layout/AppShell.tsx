import type { ReactNode } from "react"
import { useEffect, useState } from "react"
import { Menu, X } from "lucide-react"
import { NowPlaying } from '@/components/player/NowPlaying'
import { NightStage } from '@/night/NightStage'
import { useStage } from '@/night/stage'
import { ErrorBoundary } from '@/components/ui/ErrorBoundary'
import { TabBar } from '@/components/phone/TabBar'
import { usePhone } from '@/lib/phone'
import { usePhoneStore } from '@/stores/phoneStore'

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
  // on a phone the drawer is the library, which the bar at the bottom opens
  const phone = usePhone()
  const library = usePhoneStore((s) => s.library) && !!phone

  return (
    <>
      {/* The one scene behind everything */}
      <NightStage />

      {/* Mobile hamburger */}
      <button
        onClick={() => setSidebarOpen(true)}
        inert={lifted}
        className="night-menu-button night-behind btn-sec btn-icon !fixed top-3 left-4 z-50 md:!hidden"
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
        inert={lifted || (!!phone && !library)}
        data-open={library || undefined}
        className={`night-drawer fixed inset-y-0 left-0 z-50 w-60 bg-[var(--panel)] transform transition-transform duration-300 md:hidden ${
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

      <div className="app-grid grid grid-cols-1 md:grid-cols-[252px_1fr] grid-rows-[minmax(0,1fr)] h-screen overflow-hidden">
        {/* Desktop sidebar */}
        <div inert={lifted} className="night-behind night-sidebar hidden md:block overflow-y-auto">
          <ErrorBoundary>{children.sidebar}</ErrorBoundary>
        </div>
        <div
          data-scroll-main=""
          inert={lifted || library}
          className="night-behind night-main overflow-auto relative pt-14 md:pt-0">
          {children.main}
        </div>
        <div ref={dock} className="night-float"><ErrorBoundary>{children.playerBar}</ErrorBoundary>
          {phone && <TabBar />}
        </div>
      </div>

      <NowPlaying />
    </>
  )
}
