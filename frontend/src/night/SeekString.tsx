/* The seek bar: a string the song plucks, drawn on a canvas, over a real range input. React renders it when its props
   change; every frame in between is drawn without React. */
import { useEffect, useRef, useState } from "react"
import { formatDuration } from "@/lib/utils"
import { stringInks } from "./ink"
import { levelsAt, type Levels, type Levels4 } from "./levels"
import { clamp } from "./math"
import { PLACEHOLDER_PALETTE, type Palette } from "./palette"
import { keySeek, wheelSeek } from "./seek"
import { spring, step } from "./spring"
import { HEIGHT, PluckedString } from "./string"
import { useReducedMotion } from "./useReducedMotion"
import type { Mode } from "./scene"
import "./seekString.css"

export interface SeekStringProps {
  /** seconds */
  position: number
  duration: number
  playing: boolean
  onSeek: (seconds: number) => void
  /** asked every frame, for motion smoother than `position` updates */
  getPosition?: () => number
  levels?: Levels | null
  palette?: Palette
  mode?: Mode
  buffering?: boolean
  /** playlist trim, in seconds */
  trimStart?: number
  trimEnd?: number
  disabled?: boolean
  /** a straight line across the window instead of a string */
  horizon?: boolean
  className?: string
}

/** What the drawing loop reads; kept in a ref so that new props never restart it. */
type Live = SeekStringProps & { reduced: boolean }

/** One seek bar's drawing: the loop, and everything that changes between renders. */
class Painter {
  drag: number | null = null
  private string = new PluckedString()
  private flow = spring(0, 0.45)
  private grab = spring(0, 0.2)
  private levels: Levels4 = [0, 0, 0, 0]
  private raf = 0
  private tick = 0
  private last = 0
  private width = 0
  private inks: CanvasGradient[] | null = null
  private drawn = ""
  private second = -1
  private canvas: HTMLCanvasElement
  private bar: HTMLElement
  private input: HTMLInputElement
  private labels: [HTMLElement, HTMLElement]
  private live: () => Live

  constructor(
    elements: {
      canvas: HTMLCanvasElement
      bar: HTMLElement
      input: HTMLInputElement
      labels: [HTMLElement, HTMLElement]
    },
    live: () => Live,
  ) {
    this.canvas = elements.canvas
    this.bar = elements.bar
    this.input = elements.input
    this.labels = elements.labels
    this.live = live
  }

  position(): number {
    const { getPosition, position } = this.live()
    return this.drag ?? getPosition?.() ?? position
  }

  /** The size or the colours changed. */
  resize(): void {
    const w = (this.width = this.bar.clientWidth)
    const ctx = this.canvas.getContext("2d")
    if (!w || !ctx) return
    const d = Math.min(window.devicePixelRatio || 1, 2)
    this.canvas.width = w * d
    this.canvas.height = HEIGHT * d
    ctx.setTransform(d, 0, 0, d, 0, 0)
    this.inks = stringInks(ctx, w, this.live().palette ?? PLACEHOLDER_PALETTE)
    this.drawn = ""
    this.wake()
  }

  wake(): void {
    window.clearTimeout(this.tick)
    if (this.raf) return
    this.last = performance.now()
    this.raf = requestAnimationFrame(this.frame)
  }

  stop(): void {
    window.clearTimeout(this.tick)
    cancelAnimationFrame(this.raf)
    this.raf = 0
  }

  private frame = (now: number) => {
    this.raf = 0
    const { playing, mode = "full", reduced, levels = null, duration, horizon } = this.live()
    const dt = Math.min(0.05, Math.max(0, now - this.last) / 1000 || 0.016)
    this.last = now
    const held = this.drag !== null
    const alive = (playing || held) && mode !== "off" && !reduced && !horizon
    this.flow.t = alive ? 1 : 0
    this.grab.t = held ? 1 : 0
    if (reduced) this.flow.v = this.flow.s = 0
    let moving = false
    for (const p of [this.flow, this.grab]) for (let i = 0; i < 2; i++) moving = step(p, dt / 2) || moving

    const position = this.position()
    this.string.hear(now, levelsAt(levels, position, this.levels), playing || held, mode === "calm")
    this.paint(position, duration)
    // nothing moves in a flat bar that is paused: ask for no more frames. Flat and playing, only the thumb creeps on
    if (alive || moving) this.raf = requestAnimationFrame(this.frame)
    else if (playing) this.tick = window.setTimeout(() => this.wake(), this.pause(duration))
  }

  /** how long until the playhead has moved by half a pixel */
  private pause(duration: number): number {
    return duration > 0 && this.width ? clamp((500 * duration) / this.width, 30, 250) : 250
  }

  private paint(position: number, duration: number): void {
    const progress = duration > 0 ? clamp(position / duration) : 0
    const second = Math.floor(position)
    if (second !== this.second) {
      this.second = second
      this.input.value = String(position)
      this.input.setAttribute("aria-valuetext", formatDuration(position))
      const texts = [formatDuration(position), `-${formatDuration(Math.max(0, duration - position))}`]
      this.labels.forEach((label, i) => {
        if (label.textContent !== texts[i]) label.textContent = texts[i]
      })
    }
    const ctx = this.canvas.getContext("2d")
    if (!ctx || !this.inks || !this.width) return
    const flow = this.flow.v
    const key = `${(progress * this.width).toFixed(1)} ${flow < 0.01 ? 0 : this.string.phase} ${flow.toFixed(2)} ${this.grab.v.toFixed(2)}`
    if (key === this.drawn) return
    this.drawn = key
    this.bar.style.setProperty("--p", `${progress * 100}%`)
    if (this.live().horizon) this.line(ctx, progress * this.width)
    else this.string.draw(ctx, { width: this.width, progress, flow, grab: this.grab.v, inks: this.inks })
  }

  /** The horizon: straight and thin. The song moves the light above it, which the scene draws. */
  private line(ctx: CanvasRenderingContext2D, x: number): void {
    const thick = 2 + 2 * this.grab.v
    ctx.clearRect(0, 0, this.width, HEIGHT)
    ctx.fillStyle = "rgb(255 255 255/.2)"
    ctx.fillRect(x, HEIGHT / 2 - 1, this.width - x, 1)
    ctx.fillStyle = this.inks![0]
    ctx.fillRect(0, HEIGHT / 2 - thick / 2, x, thick)
  }

  /** The props changed: labels and drawing are out of date. */
  refresh(): void {
    this.second = -1
    this.wake()
  }
}

export function SeekString(props: SeekStringProps) {
  const { duration, palette, buffering, trimStart, trimEnd, disabled, horizon, className } = props
  const reduced = useReducedMotion()
  const live = useRef<Live>({ ...props, reduced })
  const painter = useRef<Painter | null>(null)
  const bar = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const bubble = useRef<HTMLSpanElement>(null)
  const passed = useRef<HTMLSpanElement>(null)
  const left = useRef<HTMLSpanElement>(null)
  const [dragging, setDragging] = useState(false)

  useEffect(() => {
    const made = new Painter(
      { canvas: canvas.current!, bar: bar.current!, input: input.current!, labels: [passed.current!, left.current!] },
      () => live.current,
    )
    painter.current = made
    const observer = new ResizeObserver(() => made.resize())
    observer.observe(bar.current!)

    // React's wheel listener is passive, and this one has to stop the page from scrolling
    const element = bar.current!
    const wheel = (event: WheelEvent) => {
      const { disabled: off, onSeek, duration: length } = live.current
      const to = off ? null : wheelSeek(event.deltaY, event.ctrlKey || event.metaKey, made.position(), length)
      if (to === null) return
      event.preventDefault()
      onSeek(to)
    }
    element.addEventListener("wheel", wheel, { passive: false })
    return () => {
      element.removeEventListener("wheel", wheel)
      observer.disconnect()
      made.stop()
      painter.current = null
    }
  }, [])

  useEffect(() => {
    live.current = { ...props, reduced }
    painter.current?.refresh()
  })

  useEffect(() => {
    painter.current?.resize()
  }, [palette])

  const at = (clientX: number) => {
    const box = bar.current!.getBoundingClientRect()
    return clamp((clientX - box.x) / box.width)
  }
  /** move the bubble, and the string with it while held */
  const point = (clientX: number) => {
    const x = at(clientX)
    bar.current!.style.setProperty("--h", `${x * 100}%`)
    bubble.current!.textContent = formatDuration(x * duration)
    const p = painter.current
    if (p && p.drag !== null) {
      p.drag = x * duration
      p.wake()
    }
  }
  /** seek to where the string was last held */
  const release = () => {
    const p = painter.current
    if (!p || p.drag === null) return
    const to = p.drag
    p.drag = null
    setDragging(false)
    props.onSeek(to)
    p.refresh()
  }

  const notch = (seconds: number | undefined) =>
    seconds && duration > 0 ? (
      <i className="night-seek-notch" style={{ left: `${clamp(seconds / duration) * 100}%` }} />
    ) : null

  return (
    <div className={`night-seek${className ? ` ${className}` : ""}`} data-horizon={horizon || undefined}>
      <span className="night-seek-time" ref={passed} />
      <div
        ref={bar}
        className="night-seek-bar"
        data-drag={dragging || undefined}
        data-buffering={buffering || undefined}
        data-disabled={disabled || undefined}
        aria-busy={buffering || undefined}
        onPointerDown={(event) => {
          const p = painter.current
          if (disabled || event.button || !p || duration <= 0) return
          event.preventDefault()
          event.currentTarget.setPointerCapture(event.pointerId)
          input.current!.focus({ preventScroll: true, focusVisible: false } as FocusOptions)
          p.drag = at(event.clientX) * duration
          setDragging(true)
          point(event.clientX)
        }}
        onPointerMove={(event) => point(event.clientX)}
        onPointerUp={(event) => {
          point(event.clientX)
          release()
        }}
        onPointerCancel={release}
      >
        <canvas ref={canvas} aria-hidden="true" />
        {notch(trimStart)}
        {notch(trimEnd)}
        <i className="night-seek-thumb" />
        <span className="night-seek-bubble" ref={bubble} aria-hidden="true" />
        <input
          ref={input}
          type="range"
          aria-label="Seek"
          min={0}
          max={duration || 100}
          step="any"
          disabled={disabled}
          onChange={(event) => props.onSeek(Number(event.target.value))}
          onKeyDown={(event) => {
            const to = keySeek(event.key, painter.current?.position() ?? props.position, duration)
            if (to === null) return
            event.preventDefault()
            props.onSeek(to)
          }}
        />
      </div>
      <span className="night-seek-time" ref={left} />
    </div>
  )
}
