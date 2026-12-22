import { ViewHeader } from "@/components/layout/ViewHeader"
import { useState, useEffect, useCallback, useRef } from "react"
import { useSettingsStore } from "@/stores/settingsStore"
import type { CrossfadeCurve } from "@/stores/settingsStore"
import { resetWelcome } from "@/components/welcome/WelcomeOverlay"
import { api } from "@/lib/api"
import { toast } from "@/lib/toast"
import type { WatchedFolder } from "@/types"
import type { ApiResponse } from "@/types"
import { checkForUpdates } from "@/lib/updater"
import { ScanDialog } from "@/components/scanner/ScanDialog"
import { AddSongDialog } from "@/components/songs/AddSongDialog"
import { UpdateCard } from "@/components/settings/UpdateCard"
import { ZoomControl } from "@/components/settings/ZoomControl"
import { LightShowControl } from "@/components/settings/LightShowControl"
import { SourcesSection } from "@/components/settings/SourcesSection"
import { SettingsCard } from "@/components/settings/SettingsCard"
import { AudioEngineSection } from "@/components/settings/AudioEngineSection"
import { ScrobblingSection } from "@/components/settings/ScrobblingSection"
import { LyricsSection } from "@/components/settings/LyricsSection"
import { TagPortabilitySection } from "@/components/settings/TagPortabilitySection"
import { usePlaylistStore } from "@/stores/playlistStore"
import { FolderSearch, Music, Upload } from "lucide-react"

export function SettingsView() {
  const crossfadeEnabled = useSettingsStore((s) => s.crossfadeEnabled)
  const crossfadeDuration = useSettingsStore((s) => s.crossfadeDuration)
  const crossfadeCurve = useSettingsStore((s) => s.crossfadeCurve)
  const replaygainMode = useSettingsStore((s) => s.replaygainMode)
  const setCrossfadeEnabled = useSettingsStore((s) => s.setCrossfadeEnabled)
  const setCrossfadeDuration = useSettingsStore((s) => s.setCrossfadeDuration)
  const setCrossfadeCurve = useSettingsStore((s) => s.setCrossfadeCurve)
  const setReplaygainMode = useSettingsStore((s) => s.setReplaygainMode)
  const respectTrims = useSettingsStore((s) => s.respectTrims)
  const setRespectTrims = useSettingsStore((s) => s.setRespectTrims)
  const continuePlayback = useSettingsStore((s) => s.continuePlayback)
  const setContinuePlayback = useSettingsStore((s) => s.setContinuePlayback)

  const durPct = ((crossfadeDuration - 1) / 11) * 100

  // ── Library management state ──────────────────────────────────────
  const [scanOpen, setScanOpen] = useState(false)
  const [addSongOpen, setAddSongOpen] = useState(false)
  const [importLoading, setImportLoading] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const fetchPlaylists = usePlaylistStore((state) => state.fetchPlaylists)

  const handleImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    setImportLoading(true)
    try {
      const formData = new FormData()
      formData.append('file', file)
      const res = await api.postUpload<{data: {playlist_id: number, name: string, matched_count: number, unmatched_paths: string[]}, message: string}>('/playlists/import', formData)
      const { name, matched_count, unmatched_paths } = res.data
      toast.success(`Imported: ${matched_count} songs matched to "${name}"`)
      if (unmatched_paths && unmatched_paths.length > 0) {
        toast(`${unmatched_paths.length} file(s) not found in library`, { duration: 6000 })
      }
      await fetchPlaylists()
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Import failed'
      toast.error(message)
    } finally {
      setImportLoading(false)
      if (fileInputRef.current) {
        fileInputRef.current.value = ''
      }
    }
  }

  // ── Watched folders state ──────────────────────────────────────────
  const [watchedFolders, setWatchedFolders] = useState<WatchedFolder[]>([])
  const [scanningId, setScanningId] = useState<number | null>(null)

  const fetchWatchedFolders = useCallback(async () => {
    try {
      const res = await api.get<ApiResponse<WatchedFolder[]>>("/watch")
      setWatchedFolders(res.data)
    } catch {
      // Silently fail — watcher may not be available
    }
  }, [])

  useEffect(() => {
    fetchWatchedFolders()
  }, [fetchWatchedFolders])

  const handleRemoveFolder = async (id: number) => {
    try {
      await api.delete(`/watch/${id}`)
      setWatchedFolders((prev) => prev.filter((f) => f.id !== id))
      toast.success("Folder removed from watch list")
    } catch {
      toast.error("Failed to remove folder")
    }
  }

  const handleTriggerScan = async (id: number) => {
    setScanningId(id)
    try {
      await api.post(`/watch/${id}/scan`, {})
      toast.success("Scan triggered")
      fetchWatchedFolders()
    } catch {
      toast.error("Failed to trigger scan")
    } finally {
      setScanningId(null)
    }
  }

  const durationPresets: { label: string; value: number }[] = [
    { label: "Short", value: 3 },
    { label: "Medium", value: 5 },
    { label: "Long", value: 8 },
    { label: "Extended", value: 12 },
  ]

  // ── Section cards ─────────────────────────────────────────────────

  const playbackCard = (
    <SettingsCard
      title="Transitions & loudness"
      description="Shape how Aurora moves between tracks."
    >
      {/* Crossfade toggle */}
      <div className="px-5 py-4 flex items-center justify-between">
        <div>
          <p className="text-[14px] text-[var(--text)] font-medium">Crossfade</p>
          <p className="text-[13px] text-[var(--text-2)] mt-0.5">
            Blend songs smoothly as they transition
          </p>
        </div>
        <button
          role="switch"
          aria-checked={crossfadeEnabled}
          onClick={() => setCrossfadeEnabled(!crossfadeEnabled)}
          className="switch"
        />
      </div>

      {/* Duration presets + slider */}
      <div
        className="px-5 py-4 border-t border-[var(--hair)] transition-opacity duration-200"
        style={{ opacity: crossfadeEnabled ? 1 : 0.35, pointerEvents: crossfadeEnabled ? "auto" : "none" }}
      >
        <div className="flex items-center justify-between mb-3">
          <p className="text-[14px] text-[var(--text)]">Duration</p>
          <span className="text-[13px] tabular-nums text-[var(--night-lit)] font-medium">
            {crossfadeDuration}s
          </span>
        </div>

        {/* Preset buttons */}
        <div className="flex gap-1.5 mb-3">
          {durationPresets.map((preset) => (
            <button
              key={preset.value}
              onClick={() => setCrossfadeDuration(preset.value)}
              className={`px-2.5 py-1 rounded-md text-[13px] font-medium transition-colors duration-150 active:bg-white/[0.03] ${
                crossfadeDuration === preset.value
                  ? "bg-[var(--night-lit)]/15 text-[var(--night-lit)]"
                  : "bg-white/[0.06] text-[var(--text-2)] hover:bg-white/[0.10] hover:text-[var(--text)]"
              }`}
            >
              {preset.label}
            </button>
          ))}
        </div>

        {/* Custom slider */}
        <div className="flex items-center gap-3">
          <span className="text-[13px] text-[var(--text-3)] w-4">1s</span>
          <input
            type="range"
            min={1}
            max={12}
            step={1}
            value={crossfadeDuration}
            onChange={(e) => setCrossfadeDuration(Number(e.target.value))}
            className="range flex-1"
            style={{ ["--pct" as string]: `${durPct}%` }}
            aria-label="Crossfade duration"
          />
          <span className="text-[13px] text-[var(--text-3)] w-5">12s</span>
        </div>
      </div>

      {/* Crossfade curve */}
      <div
        className="px-5 py-4 border-t border-[var(--hair)] transition-opacity duration-200"
        style={{ opacity: crossfadeEnabled ? 1 : 0.35, pointerEvents: crossfadeEnabled ? "auto" : "none" }}
      >
        <div className="flex items-center justify-between mb-3">
          <div>
            <p className="text-[14px] text-[var(--text)] font-medium">Fade curve</p>
            <p className="text-[13px] text-[var(--text-2)] mt-0.5">
              How the two songs blend during transition
            </p>
          </div>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-2 xl:grid-cols-4 gap-2">
          {([
            {
              value: "linear" as CrossfadeCurve,
              label: "Linear",
              outgoing: "M 0 0 L 80 40",
              incoming: "M 0 40 L 80 0",
            },
            {
              value: "equalpower" as CrossfadeCurve,
              label: "Equal Power",
              outgoing: "M 0 0 C 20 0 60 40 80 40",
              incoming: "M 0 40 C 20 40 60 0 80 0",
            },
            {
              value: "overlap" as CrossfadeCurve,
              label: "Overlap",
              outgoing: "M 0 0 L 65 0 L 80 40",
              incoming: "M 0 0 L 80 0",
            },
            {
              value: "lagged" as CrossfadeCurve,
              label: "Lagged",
              outgoing: "M 0 0 L 80 40",
              incoming: "M 0 40 L 40 40 L 80 0",
            },
          ]).map(({ value, label, outgoing, incoming }) => (
            <button
              key={value}
              onClick={() => setCrossfadeCurve(value)}
              aria-pressed={crossfadeCurve === value}
              className="flex cursor-pointer flex-col items-center gap-1.5 rounded-[16px] bg-[var(--fill-soft)] px-3 py-3 text-[13px] font-medium text-[var(--text-2)] transition-colors hover:bg-[var(--fill)] hover:text-[var(--text)] aria-pressed:bg-[var(--fill)] aria-pressed:text-[var(--night-lit)] aria-pressed:shadow-[inset_0_0_0_1px_var(--night-lit)]"
            >
              <svg viewBox="0 0 80 40" className="w-20 h-10" fill="none">
                <line x1="0" y1="20" x2="80" y2="20" stroke="currentColor" strokeOpacity={0.15} strokeWidth="0.75" strokeDasharray="2 2" />
                <path d={outgoing} stroke="var(--text-3)" strokeWidth="1.5" />
                <path d={incoming} stroke="currentColor" strokeWidth="1.5" strokeDasharray="3 2" />
              </svg>
              <span>{label}</span>
            </button>
          ))}
        </div>
        <p className="text-[13px] text-[var(--text-3)] mt-2">
          {crossfadeCurve === "linear" && "Both tracks fade evenly — a smooth X-shaped crossfade."}
          {crossfadeCurve === "equalpower" && "Keeps combined volume steady so the mix doesn't dip in the middle."}
          {crossfadeCurve === "overlap" && "Both play at full volume, then the old track cuts out at the end."}
          {crossfadeCurve === "lagged" && "Outgoing starts fading first; incoming joins halfway through."}
        </p>
      </div>

      {/* ReplayGain mode */}
      <div className="px-5 py-4 border-t border-[var(--hair)]">
        <div className="flex items-center justify-between mb-3">
          <div>
            <p className="text-[14px] text-[var(--text)] font-medium">ReplayGain</p>
            <p className="text-[13px] text-[var(--text-2)] mt-0.5">
              Normalize loudness across songs
            </p>
          </div>
        </div>
        <div className="flex gap-2">
          {(["off", "track", "album"] as const).map((mode) => (
            <button
              key={mode}
              onClick={() => setReplaygainMode(mode)}
              aria-pressed={replaygainMode === mode}
              className="chip"
            >
              {mode === "off" ? "Off" : mode === "track" ? "Track" : "Album"}
            </button>
          ))}
        </div>
      </div>

      {/* Respect song trims */}
      <div className="px-5 py-4 border-t border-[var(--hair)] flex items-center justify-between">
        <div>
          <p className="text-[14px] text-[var(--text)] font-medium">Respect song trims</p>
          <p className="text-[13px] text-[var(--text-2)] mt-0.5">
            Play playlist songs between their trim points and crossfade at the trim-out
          </p>
        </div>
        <button
          role="switch"
          aria-checked={respectTrims}
          aria-label="Respect song trims"
          onClick={() => setRespectTrims(!respectTrims)}
          className="switch"
        />
      </div>

      {/* Continue playback */}
      <div className="px-5 py-4 border-t border-[var(--hair)] flex items-center justify-between">
        <div>
          <p className="text-[14px] text-[var(--text)] font-medium">Continue playback</p>
          <p className="text-[13px] text-[var(--text-2)] mt-0.5">
            When an album or playlist ends, continue with songs from your library
          </p>
        </div>
        <button
          role="switch"
          aria-checked={continuePlayback}
          aria-label="Continue playback"
          onClick={() => setContinuePlayback(!continuePlayback)}
          className="switch"
        />
      </div>

      {/* Manual skip info */}
      <div className="px-5 py-4 border-t border-[var(--hair)] flex items-center justify-between">
        <p className="text-[13px] text-[var(--text-2)]">Manual skip fade</p>
        <span className="text-[13px] tabular-nums text-[var(--text-3)]">1s (fixed)</span>
      </div>

      <AudioEngineSection />
    </SettingsCard>
  )

  const libraryCard = (
    <SettingsCard
      title="Import & intake"
      description="Add music to your library from files and folders."
    >
      <div className="grid grid-cols-3 lg:grid-cols-1 xl:grid-cols-3 gap-3 p-4">
        {/* Scan Folder tile */}
        <button
          onClick={() => setScanOpen(true)}
          className="flex flex-col items-start gap-2 p-4 rounded-xl bg-white/[0.03] hover:bg-white/[0.06] transition-colors text-left group"
        >
          <FolderSearch className="h-5 w-5 text-[var(--text-2)] group-hover:text-[var(--night-lit)] transition-colors" />
          <div>
            <p className="text-[13px] text-[var(--text)] font-medium">Scan folder</p>
            <p className="text-[13px] text-[var(--text-2)] mt-0.5">
              Index a folder of music.
            </p>
          </div>
        </button>

        {/* Add Song tile */}
        <button
          onClick={() => setAddSongOpen(true)}
          className="flex flex-col items-start gap-2 p-4 rounded-xl bg-white/[0.03] hover:bg-white/[0.06] transition-colors text-left group"
        >
          <Music className="h-5 w-5 text-[var(--text-2)] group-hover:text-[var(--night-lit)] transition-colors" />
          <div>
            <p className="text-[13px] text-[var(--text)] font-medium">Add song</p>
            <p className="text-[13px] text-[var(--text-2)] mt-0.5">
              Import one local file.
            </p>
          </div>
        </button>

        {/* Import Playlist tile */}
        <button
          onClick={() => fileInputRef.current?.click()}
          disabled={importLoading}
          className="flex flex-col items-start gap-2 p-4 rounded-xl bg-white/[0.03] hover:bg-white/[0.06] transition-colors text-left group disabled:opacity-50"
        >
          {importLoading ? (
            <span className="h-5 w-5 rounded-full border-2 border-current border-t-transparent text-[var(--text-2)]" />
          ) : (
            <Upload className="h-5 w-5 text-[var(--text-2)] group-hover:text-[var(--night-lit)] transition-colors" />
          )}
          <div>
            <p className="text-[13px] text-[var(--text)] font-medium">Import playlist</p>
            <p className="text-[13px] text-[var(--text-2)] mt-0.5">
              Create a playlist from M3U, M3U8, or JSON.
            </p>
          </div>
        </button>
      </div>

      <TagPortabilitySection />
    </SettingsCard>
  )

  const watchCard = (
    <SettingsCard
      title="Auto-watch"
      description="Aurora checks these folders for new or changed files."
    >
      <div className="px-5 py-4">
        {watchedFolders.length === 0 ? (
          <div
            className="rounded-lg px-4 py-3 text-center"
            style={{ background: "var(--fill-soft)" }}
          >
            <p className="text-[13px] text-[var(--text-3)]">
              No folders watched yet. Add one from Scan folder.
            </p>
          </div>
        ) : (
          <div className="space-y-2">
            {watchedFolders.map((folder) => (
              <div
                key={folder.id}
                className="flex items-center gap-3 rounded-lg px-3 py-2.5"
                style={{
                  background: "var(--fill-soft)",
                  boxShadow: "inset 0 0 0 1px var(--hair)",
                }}
              >
                {/* Status dot */}
                <span
                  className={`w-1.5 h-1.5 rounded-full flex-shrink-0 ${
                    folder.is_active ? "bg-green-400" : "bg-[var(--text-3)]"
                  }`}
                />

                {/* Path + metadata */}
                <div className="flex-1 min-w-0">
                  <p className="text-[13px] text-[var(--text)] truncate font-mono">
                    {folder.folder_path}
                  </p>
                  {folder.last_scan_at && (
                    <p className="text-[13px] text-[var(--text-3)] mt-0.5">
                      Last scan: {new Date(folder.last_scan_at).toLocaleString()}
                    </p>
                  )}
                </div>

                {/* Action buttons */}
                <div className="flex items-center gap-1.5 flex-shrink-0">
                  <button
                    onClick={() => handleTriggerScan(folder.id)}
                    disabled={scanningId === folder.id}
                    className="btn-sec btn-xs"
                  >
                    {scanningId === folder.id ? "Scanning…" : "Scan now"}
                  </button>
                  <button
                    onClick={() => handleRemoveFolder(folder.id)}
                    className="btn-quiet btn-xs hover:!text-[var(--danger)]"
                  >
                    Remove
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </SettingsCard>
  )

  const addonsCard = (
    <SettingsCard
      id="sources"
      className="max-lg:order-1"
      title="Online sources"
      description="Add streaming/search providers when an addon is available."
    >
      <SourcesSection embedded />
      <ScrobblingSection />
      <LyricsSection />
    </SettingsCard>
  )

  const appearanceCard = (
    <SettingsCard
      className="max-lg:order-2"
      title="Desktop behavior"
      description="Interface scale, updates, and first-run help."
    >
      {/* Zoom */}
      <div className="px-5 py-4 flex items-center justify-between">
        <div>
          <p className="text-[14px] text-[var(--text)] font-medium">Zoom</p>
          <p className="text-[13px] text-[var(--text-2)] mt-0.5">
            Scale the entire interface.
          </p>
        </div>
        <ZoomControl />
      </div>

      <div className="px-5 py-4 border-t border-[var(--hair)] flex items-center justify-between gap-3">
        <p className="text-[14px] text-[var(--text)] font-medium">Light show</p>
        <LightShowControl />
      </div>

      {/* Update card (embedded) */}
      <UpdateCard embedded />

      {/* Check for updates */}
      <div className="px-5 py-4 border-t border-[var(--hair)]">
        <button
          onClick={() => checkForUpdates(true)}
          className="btn-sec btn-sm"
        >
          Check for updates
        </button>
      </div>

      {/* Reset welcome screen */}
      <div className="px-5 py-4 border-t border-[var(--hair)]">
        <button
          onClick={() => {
            resetWelcome()
            window.location.reload()
          }}
          className="btn-sec btn-sm"
        >
          Reset welcome screen
        </button>
      </div>
    </SettingsCard>
  )

  return (
    <div className="w-full max-w-[1280px] pb-4">
      <ViewHeader title="Settings" />

      <div className="flex flex-col gap-4 px-4 md:px-8 lg:flex-row lg:items-start xl:gap-6">
        <div className="flex min-w-0 flex-[1.05] flex-col gap-4 max-lg:contents xl:gap-6">
          {playbackCard}
          {addonsCard}
        </div>
        <div className="flex min-w-0 flex-[0.95] flex-col gap-4 max-lg:contents xl:gap-6">
          {libraryCard}
          {watchCard}
          {appearanceCard}
        </div>
      </div>

      {/* Hidden file input for import */}
      <input
        ref={fileInputRef}
        type="file"
        accept=".m3u,.m3u8,.json"
        className="hidden"
        onChange={handleImport}
      />

      {/* Dialogs */}
      <ScanDialog open={scanOpen} onOpenChange={setScanOpen} onScanComplete={fetchWatchedFolders} />
      <AddSongDialog open={addSongOpen} onOpenChange={setAddSongOpen} />
    </div>
  )
}
