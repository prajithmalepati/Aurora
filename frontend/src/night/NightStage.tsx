/* The canvas behind the whole app, and everything that keeps its one scene up to date. Nothing here renders again after
   mounting: the stores are listened to directly. */
import { useEffect, useRef } from "react"
import { phoneShape } from "@/lib/phone"
import { stored } from "@/lib/storage"
import { usePhoneStore } from "@/stores/phoneStore"
import { usePlayerStore } from "@/stores/playerStore"
import { useSettingsStore } from "@/stores/settingsStore"
import { useSongStore } from "@/stores/songStore"
import { stage } from "./appStage"
import { paintPage } from "./paintPage"
import { Scene, type Ground, type Look } from "./scene"
import { CORNER_VARS } from "./shape"
import { useStage } from "./stage"
import "./night.css"

/** What a phone's picture is drawn with for each dot of the page, and its glass. */
const PHONE_DPR = 1.75
const PHONE_GLASS_DPR = 3

/** The window: its size, whether anyone is looking or here, and how much motion they asked for. */
function followWindow(scene: Scene): () => void {
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)")
  const size = () => {
    const dpr = window.devicePixelRatio
    // a phone's screen has far more dots than the soft sky needs, but the rim of a pane is as thin as one of them
    if (phoneShape()) scene.setViewport(window.innerWidth, window.innerHeight, Math.min(dpr, PHONE_DPR), Math.min(dpr, PHONE_GLASS_DPR))
    else scene.setViewport(window.innerWidth, window.innerHeight, dpr)
    stage.measure()
  }
  const motion = () => scene.setReducedMotion(reduced.matches)
  const seen = () => {
    if (!document.hidden) scene.wake()
  }
  // the room dims when nobody has moved for a while; standing still and paused, there is nothing to put back
  const here = () => {
    if (usePlayerStore.getState().isPlaying) scene.touch()
  }
  const rolled = () => scene.rolled()
  size()
  motion()
  window.addEventListener("resize", size)
  reduced.addEventListener("change", motion)
  document.addEventListener("visibilitychange", seen)
  document.addEventListener("pointermove", here, { passive: true })
  document.addEventListener("keydown", here)
  document.addEventListener("scroll", rolled, { passive: true, capture: true })
  return () => {
    window.removeEventListener("resize", size)
    reduced.removeEventListener("change", motion)
    document.removeEventListener("visibilitychange", seen)
    document.removeEventListener("pointermove", here)
    document.removeEventListener("keydown", here)
    document.removeEventListener("scroll", rolled, { capture: true })
  }
}

const lookOf = (s: ReturnType<typeof useSettingsStore.getState>): Look => ({
  pulse: s.pulse,
  bass: s.coverBass,
  floor: s.floorCovers,
  brightness: s.auroraBrightness / 100,
  dim: s.dimWhenIdle,
  aurora: s.aurora,
  around: s.skyAround,
})

/** What a page has below it, as far as that can be told before it is drawn. */
function groundOf(view: ReturnType<typeof useSongStore.getState>["view"]): Ground {
  if (view.kind === "albums" || view.kind === "filter") return "wall"
  return view.kind !== "settings" && useSettingsStore.getState().coversAbove ? "covers" : "none"
}

/** The stores: what is queued, whether it plays, which page is asked for, and the settings of the look. */
function followStores(scene: Scene): () => void {
  const player = usePlayerStore.getState()
  stage.setQueue(player.queue, player.queueIndex, player.repeatMode === "all")
  stage.setPlaying(player.isPlaying)
  const offPlayer = usePlayerStore.subscribe((s, was) => {
    if (s.queue !== was.queue || s.queueIndex !== was.queueIndex || s.repeatMode !== was.repeatMode) {
      stage.setQueue(s.queue, s.queueIndex, s.repeatMode === "all")
    }
    if (s.isPlaying !== was.isPlaying) stage.setPlaying(s.isPlaying)
    if (!s.currentSong && was.currentSong) stage.lift(false)
  })
  scene.setMode(useSettingsStore.getState().lightShow)
  const setLook = (look: Look) => {
    scene.setLook(look)
    document.documentElement.toggleAttribute("data-sky-around", look.around)
  }
  setLook(lookOf(useSettingsStore.getState()))
  const offSettings = useSettingsStore.subscribe((s, was) => {
    if (s.lightShow !== was.lightShow) scene.setMode(s.lightShow)
    const [look, before] = [lookOf(s), lookOf(was)]
    if ((Object.keys(look) as (keyof Look)[]).some((k) => look[k] !== before[k])) setLook(look)
  })
  // with the press itself, not once the new page is drawn
  const offView = useSongStore.subscribe((s, was) => {
    if (s.view !== was.view) stage.expect(groundOf(s.view))
  })
  // a press in the library first says which page comes, then closes it: heard the other way round, the old page would show
  const offLibrary = usePhoneStore.subscribe((s) => queueMicrotask(() => stage.setOver(s.library && !!phoneShape())))
  return () => {
    offPlayer()
    offSettings()
    offView()
    offLibrary()
  }
}

/** The page's own styles hang on this, set in the same moment as the state so that "Back" can take focus at once. */
function markLifted(): () => void {
  const mark = (lifted: boolean) => document.documentElement.toggleAttribute("data-night-now", lifted)
  mark(useStage.getState().lifted)
  return useStage.subscribe((s) => mark(s.lifted))
}

export function NightStage() {
  const canvas = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    for (const [name, value] of Object.entries(CORNER_VARS)) document.documentElement.style.setProperty(name, value)
    // an emulator draws with the processor: for its pictures, the checks' build may ask for the scene all the same
    const allowSoftware = !!import.meta.env.VITE_ANDROID_CHECKS && stored("aurora-software-scene") === "1"
    const made = new Scene(canvas.current!, { covers: [], allowSoftware, onFrame: (frame) => stage.emit(frame), onPicture: (picture) => stage.picture(picture) })
    const offFrame = stage.onFrame(paintPage())
    const offWindow = followWindow(made)
    stage.attach(made)
    const offStores = followStores(made)
    const offLifted = markLifted()
    return () => {
      offLifted()
      offStores()
      offWindow()
      offFrame()
      stage.detach()
      made.dispose()
    }
  }, [])

  const flat = useStage((s) => s.flat)
  return <canvas ref={canvas} className="night-gl" data-flat={flat || undefined} aria-hidden="true" />
}
