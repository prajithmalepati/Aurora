/* The canvas behind the whole app, and everything that keeps its one scene up to date. Nothing here renders again after
   mounting: the stores are listened to directly. */
import { useEffect, useRef } from "react"
import { usePlayerStore } from "@/stores/playerStore"
import { useLookDraft } from "@/stores/lookDraftStore"
import { useSettingsStore } from "@/stores/settingsStore"
import { stage } from "./appStage"
import { rgb } from "./ink"
import { Scene, type SceneFrame } from "./scene"
import { useStage } from "./stage"
import "./night.css"

/** What the page itself shows of a frame: the colour of the light, and the small cover while its copy is in the air. */
function paintPage() {
  let key = ""
  let aside = ""
  let sky: SceneFrame["sky"] | null = null
  return (frame: SceneFrame) => {
    const root = document.documentElement
    if (frame.key !== key) {
      key = frame.key
      // with nothing on there is no light to take a colour from: the stylesheet's own stays
      if (key === "rgb(0 0 0)") root.style.removeProperty("--night-key")
      else root.style.setProperty("--night-key", key)
    }
    if (frame.sky !== sky) {
      sky = frame.sky
      sky.forEach((colour, i) => root.style.setProperty(`--sky-${i}`, rgb(colour)))
    }
    root.toggleAttribute("data-night-flying", frame.flying)
    const next = frame.aside.toFixed(3)
    if (next !== aside) root.style.setProperty("--aside", (aside = next))
  }
}

/** The window: its size, whether anyone is looking or here, and how much motion they asked for. */
function followWindow(scene: Scene): () => void {
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)")
  const size = () => {
    scene.setViewport(window.innerWidth, window.innerHeight, window.devicePixelRatio)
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

/** The stores: what is queued, whether it plays, and the light show setting. */
function followStores(scene: Scene): () => void {
  const player = usePlayerStore.getState()
  stage.setQueue(player.queue, player.queueIndex)
  stage.setPlaying(player.isPlaying)
  const offPlayer = usePlayerStore.subscribe((s, was) => {
    if (s.queue !== was.queue || s.queueIndex !== was.queueIndex) stage.setQueue(s.queue, s.queueIndex)
    if (s.isPlaying !== was.isPlaying) stage.setPlaying(s.isPlaying)
    if (!s.currentSong && was.currentSong) stage.lift(false)
  })
  scene.setMode(useSettingsStore.getState().lightShow)
  const offSettings = useSettingsStore.subscribe((s, was) => {
    if (s.lightShow !== was.lightShow) scene.setMode(s.lightShow)
  })
  const shine = () => scene.setBrightness(useLookDraft.getState().brightness / 100)
  shine()
  const offLook = useLookDraft.subscribe(shine)
  return () => {
    offLook()
    offPlayer()
    offSettings()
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
    const made = new Scene(canvas.current!, { covers: [], onFrame: (frame) => stage.emit(frame) })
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
