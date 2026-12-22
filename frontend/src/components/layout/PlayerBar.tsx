import { usePlayerStore } from "@/stores/playerStore"
import { isPlayable } from "@/stores/playerStore"
import { useSongStore } from "@/stores/songStore"
import { useAddonStore } from "@/stores/addonStore"
import { useAudioPlayer } from "@/hooks/useAudioPlayer"
import {
  SkipBack, SkipForward, Play, Pause, Volume2, Volume1, VolumeX, Shuffle, Repeat, Repeat1, ListMusic, Cloud,
  Moon,
} from "lucide-react"
import { PlayerSeek } from "@/components/player/PlayerSeek"
import { QueuePanel } from "@/components/player/QueuePanel"
import { usePanelStore } from "@/stores/panelStore"
import { LyricsButton } from "@/components/lyrics/LyricsButton"
import { useState, useEffect } from "react"
import { registerSeek } from "@/lib/seekBridge"
import { formatFileSize, formatLabel, qualityLabel } from "@/lib/utils"
import type { Song } from "@/types"
import { displayArtist } from "@/lib/displayArtist"
import { addonName } from "@/lib/addonName"
import { stage } from "@/night/appStage"
import { Cover } from "@/night/Cover"
import { menuProps } from "@/components/menu/menuProps"
import { MoreButton } from "@/components/menu/MoreButton"
import { queueTarget } from "@/components/menu/targets"
import { useStage } from "@/night/stage"
import { squircle } from "@/night/shape"

function AudioMetadataLine({ song }: { song: Song }) {
  const fmt = song.file_format
  const quality = qualityLabel(song)
  const size = formatFileSize(song.file_size)
  if (!fmt && !quality && !size) return null
  const parts = [fmt && formatLabel(fmt), quality, size].filter(Boolean)
  return <small className="night-quality">{parts.join(" · ")}</small>
}

/** Small armed-sleep-timer marker: moon + minutes left (or "End of track"). */
function SleepTimerIndicator() {
  const timer = usePlayerStore((state) => state.sleepTimer)
  const [now, setNow] = useState(() => Date.now())
  const endsAt = timer?.mode === "minutes" ? timer.endsAt : null
  useEffect(() => {
    if (endsAt === null) return
    // eslint-disable-next-line react-hooks/set-state-in-effect -- refresh the clock when a timer is armed
    setNow(Date.now())
    const id = setInterval(() => setNow(Date.now()), 15_000)
    return () => clearInterval(id)
  }, [endsAt])
  if (!timer) return null
  const label = timer.mode === "minutes" ? `${Math.max(1, Math.ceil((timer.endsAt - now) / 60_000))}m` : "End of track"
  return (
    <span className="night-sleep" title="Sleep timer" aria-label={`Sleep timer: ${label}`}>
      <Moon size={12} strokeWidth={1.75} />
      {label}
    </span>
  )
}

const MINI_CLIP = squircle(48, 48, 12)
const narrow = () => window.matchMedia("(max-width: 639px)")

/** The bar is drawn as glass by the stage; a phone-sized one has squarer corners. */
function useBarGlass() {
  const [bar, setBar] = useState<HTMLElement | null>(null)
  useEffect(() => {
    if (!bar) return
    const query = narrow()
    const draw = () => stage.setGlass("bar", bar, { r: query.matches ? 24 : 38, frost: 3.5 })
    draw()
    query.addEventListener("change", draw)
    return () => {
      query.removeEventListener("change", draw)
      stage.setGlass("bar", null)
    }
  }, [bar])
  return setBar
}

/** stable, so that React does not take the cover away and give it back on every render */
const miniRef = (element: HTMLElement | null) => stage.setMini(element)

/** The cover and title, which open Now Playing; while it is open, what comes next. */
function WhoIsPlaying({ song, hasSong }: { song: Song; hasSong: boolean }) {
  const lifted = useStage((s) => s.lifted)
  const next = usePlayerStore(
    (s) => s.queue[s.queueIndex + 1] ?? (s.repeatMode === "all" ? s.queue[0] : undefined),
  )
  const isCrossfading = usePlayerStore((s) => s.isCrossfading)
  const crossfadeFromTitle = usePlayerStore((s) => s.crossfadeFromTitle)
  const addons = useAddonStore((s) => s.addons)
  const target = () => queueTarget(song, usePlayerStore.getState().queueIndex, true)

  return (
    <div className="night-who has-more" {...menuProps(target)}>
      <button
        className="night-open"
        onClick={() => stage.lift(!lifted)}
        aria-label={lifted ? "Close Now Playing" : "Open Now Playing"}
      />
      <span className="night-mini" ref={miniRef} style={{ clipPath: MINI_CLIP }}>
        <Cover song={song} />
      </span>
      {hasSong ? (
        <span className="night-tx" key={song.id}>
          <span className="night-name">
            <b title={song.title}>{song.title || "Untitled"}</b>
            {song.source.startsWith("addon:") && (
              <span className="night-badge">
                <Cloud size={10} />
                {addonName(song.source, addons)}
              </span>
            )}
          </span>
          <em>{displayArtist(song)}</em>
          {isCrossfading && crossfadeFromTitle ? (
            <small className="night-fade">
              <span>
                from <i>{crossfadeFromTitle}</i>
              </span>
            </small>
          ) : (
            <AudioMetadataLine song={song} />
          )}
        </span>
      ) : (
        <span className="night-tx">
          <em>Nothing playing</em>
        </span>
      )}
      {hasSong && !lifted && <MoreButton target={target} label={`More for ${song.title}`} className="relative z-10" />}
      {lifted && (
        <span className="night-nx">
          <em>Up next</em>
          <b>{next ? next.title : "Nothing queued"}</b>
        </span>
      )}
    </div>
  )
}

function Volume() {
  const volume = usePlayerStore((state) => state.volume)
  const setVolume = usePlayerStore((state) => state.setVolume)
  const toggleMute = usePlayerStore((state) => state.toggleMute)
  const percent = Math.round(Math.min(1, volume) * 100)
  const Icon = percent === 0 ? VolumeX : percent < 45 ? Volume1 : Volume2
  return (
    <div
      className="night-vol"
      onWheel={(event) => setVolume(volume - Math.sign(event.deltaY) * 0.05)}
    >
      <button className="night-ib" onClick={toggleMute} aria-label={volume > 0 ? "Mute" : "Unmute"}>
        <Icon size={19} strokeWidth={1.75} />
      </button>
      <input
        type="range"
        min={0}
        max={1}
        step={0.01}
        value={volume}
        onChange={(e) => setVolume(Number(e.target.value))}
        style={{ ["--p" as string]: `${percent}%` }}
        aria-label="Volume"
      />
      <span className="night-percent">{percent}%</span>
    </div>
  )
}

function shuffleLibrary() {
  const playable = useSongStore.getState().songs.filter(isPlayable)
  if (playable.length === 0) return
  const shuffled = [...playable].sort(() => Math.random() - 0.5)
  usePlayerStore.getState().playSong(shuffled[0], shuffled)
}

/** Before the first song of the session. */
function IdleBar() {
  return (
    <>
      <span className="night-idle">
        Nothing playing<small>Pick a song or press Play</small>
      </span>
      <button className="night-shuffle-all" onClick={shuffleLibrary}>
        Shuffle library
      </button>
    </>
  )
}

function Transport({ hasSong, seekTo }: { hasSong: boolean; seekTo: (s: number) => void }) {
  const isPlaying = usePlayerStore((state) => state.isPlaying)
  const togglePlay = usePlayerStore((state) => state.togglePlay)
  const next = usePlayerStore((state) => state.skip)
  const previous = usePlayerStore((state) => state.previous)
  const repeatMode = usePlayerStore((state) => state.repeatMode)
  const cycleRepeat = usePlayerStore((state) => state.cycleRepeat)
  const isShuffled = usePlayerStore((state) => state.isShuffled)
  const toggleShuffle = usePlayerStore((state) => state.toggleShuffle)
  const isBuffering = usePlayerStore((state) => state.isBuffering)

  const RepeatIcon = repeatMode === "one" ? Repeat1 : Repeat
  const repeatLabel = repeatMode === "none" ? "Repeat off" : repeatMode === "all" ? "Repeat all" : "Repeat one"

  return (
    <div className="night-tp">
      <button
        className="night-ib night-toggle"
        data-on={isShuffled || undefined}
        onClick={toggleShuffle}
        disabled={!hasSong}
        aria-label={isShuffled ? "Shuffle on" : "Shuffle off"}
      >
        <Shuffle size={16} strokeWidth={1.75} />
      </button>
      <button
        className="night-ib"
        onClick={() => { if (usePlayerStore.getState().seek > 3) seekTo(0); else { seekTo(0); previous() } }}
        disabled={!hasSong}
        aria-label="Previous"
      >
        <SkipBack size={20} fill="currentColor" strokeWidth={2} />
      </button>
      <button
        className="night-pp"
        onClick={togglePlay}
        disabled={!hasSong}
        aria-label={isPlaying ? "Pause" : "Play"}
        aria-busy={isBuffering || undefined}
      >
        {isBuffering && <span className="absolute inset-0 rounded-full pointer-events-none star-buffering" />}
        {isPlaying ? (
          <Pause size={22} fill="currentColor" strokeWidth={0} />
        ) : (
          <Play size={22} fill="currentColor" strokeWidth={0} className="translate-x-[1px]" />
        )}
      </button>
      <button className="night-ib" onClick={next} disabled={!hasSong} aria-label="Next">
        <SkipForward size={20} fill="currentColor" strokeWidth={2} />
      </button>
      <button
        className="night-ib night-toggle"
        data-on={repeatMode !== "none" || undefined}
        onClick={cycleRepeat}
        disabled={!hasSong}
        aria-label={repeatLabel}
      >
        <RepeatIcon size={16} strokeWidth={1.75} />
      </button>
    </div>
  )
}

export function PlayerBar() {
  const { seekTo } = useAudioPlayer()
  useEffect(() => {
    registerSeek(seekTo)
    return () => registerSeek(null)
  }, [seekTo])
  const currentSong = usePlayerStore((state) => state.currentSong)
  const flat = useStage((state) => state.flat)
  const barRef = useBarGlass()
  const queueOpen = usePanelStore((state) => state.open === "queue")
  const { toggle, close } = usePanelStore.getState()

  // Once currentSong is set it only returns to null when the queue is cleared
  const hasSong = currentSong !== null && isPlayable(currentSong)

  return (
    <div className="night-dock">
      <footer
        ref={barRef}
        className="night-bar"
        data-flat={flat || undefined}
        data-idle={currentSong === null || undefined}
      >
        {currentSong === null ? (
          <IdleBar />
        ) : (
          <>
            <WhoIsPlaying song={currentSong} hasSong={hasSong} />
            <Transport hasSong={hasSong} seekTo={seekTo} />
            <PlayerSeek song={currentSong} hasSong={hasSong} seekTo={seekTo} />
            <div className="night-side">
              <SleepTimerIndicator />
              <LyricsButton seekTo={seekTo} />
              <button
                className="night-ib"
                onClick={() => toggle("queue")}
                aria-expanded={queueOpen}
                disabled={!hasSong}
                aria-label="Open queue"
              >
                <ListMusic size={18} strokeWidth={1.75} />
              </button>
              <Volume />
            </div>
          </>
        )}
      </footer>
      <QueuePanel open={queueOpen} onClose={close} />
    </div>
  )
}
