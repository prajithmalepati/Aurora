/* The WebGL2 renderer. It draws one frame description and keeps nothing about the music or the songs. */
import type { RGB } from "./palette"
import { CELL, COLS, DEPTH, FLOOR_LAYERS, ROWS, STRIDE } from "./floor"
import * as S from "./shaders"

/** A cover standing on the ground in Now Playing. */
export interface Sprite {
  x: number
  y: number
  s: number
  a: number
  l: number
  layer: number
  refl: number
  glow: number
  tint: RGB
  /** distance from the front, for drawing order */
  z: number
  /** how far its light reaches, against the song page */
  wide?: number
  /** on its way to or from a wall: it stands before the land under a list */
  over?: boolean
}

/** A pane of glass to draw over the scene, in CSS pixels. */
export interface GlassPane {
  x: number
  y: number
  w: number
  h: number
  rx: number
  ry: number
  /** power of the corner curve */
  n: number
  frost: number
  a: number
}

type Uniform = number | number[]

export interface RoomFrame {
  u: Record<string, Uniform> & { uF: number }
  /** camera and light of the wall, in place of those of the ground */
  wall: Record<string, Uniform>
  /** advance the aurora picture this frame */
  sky: boolean
  env: Uint8Array
  /** eight floats per tile: x, y, size, lift, visibility, layer (sharp ones count down from -1), glow, seed */
  tiles: Float32Array
  count: number
  tilt: [number, number]
  beat: number
  wallFade: number
  fieldFade: number
  /** the floor's place under the camera, and how far it has rolled */
  floor: { at: [number, number]; roll: number }
  /** the horizon as it is now: height above the bottom in px, and the height of the sky above it in windows */
  rim: [number, number]
  /** the land under a list, in CSS px: where the floor begins to become it, where it is whole, and how much */
  shore: [number, number, number]
  /** the sky goes on behind lists too, over still water */
  around: boolean
  aurora: S.Aurora
  /** how strong its light is, on every page alike */
  skyLight: number

  /** where that sky is held down behind a list: from, fully from, how much, and the side bar's edge */
  list: number[]
  /** its colour as shown, 0..1 */
  land: RGB
  sprites: Sprite[]
  glass: GlassPane[]
  /** how strongly the edge of a pane bends what lies under it, how wide that edge is (px), how much clearer than `frost`
   *  its middle is, and how much bright things are held back, for the words on it */
  lens: [number, number, number, number]
  hor: number
  head: number
  bloom: number
  thr: number
  tint: RGB
}

export interface Room {
  /** how many different covers the wall can hold */
  readonly layers: number
  /** `d`: pixels of the picture for each of the page; `out`: those of the canvas, and of the glass on it */
  size(w: number, h: number, d: number, out?: number): void
  draw(frame: RoomFrame): void
  /** a 144×144 picture for a wall layer */
  thumb(layer: number, source: HTMLCanvasElement): void
  thumbsDone(): void
  /** a 440×440 picture for one of the Now Playing layers */
  cover(layer: number, source: HTMLCanvasElement): void
  coversDone(): void
  /** a 320×320 picture for a cover on the wall that is shown larger than its small one */
  sharp(layer: number, source: HTMLCanvasElement): void
  sharpDone(): void
  /** take the picture of a wall layer into a layer of the floor, which keeps it */
  floorPicture(floorLayer: number, wallLayer: number): void
  floorDone(): void
  floorRow(row: number, data: Float32Array): void
  /** `keepFloor`: another renderer for this canvas takes over the floor's pictures */
  dispose(keepFloor?: boolean): void
}

export interface RoomOptions {
  /** draw even when the processor does the drawing (tests only) */
  allowSoftware?: boolean
  /** the context came back: every picture has to be uploaded again */
  onRestore?: () => void
}

/** the song page and a page's own shelf stand up eleven each, and those may be changing, or all go for others */
export const HERO_LAYERS = 36
/** as many covers as a wall shows at once, unless it is so large that they are small in it */
export const SHARP_LAYERS = 48
export const SHARP_SIZE = 320

const SKY_MIN = 480
const SKY_MAX = 1280

/** The aurora's own picture: a third of the canvas wide, within limits, and always the same shape. */
export function skySize(canvasWidth: number): { w: number; h: number } {
  const w = Math.min(SKY_MAX, Math.max(SKY_MIN, Math.round(canvasWidth / 3)))
  return { w, h: Math.round(w * 0.45) }
}

interface Program {
  p: WebGLProgram
  a: WebGLShader
  b: WebGLShader
  u: Record<string, [WebGLUniformLocation, number]>
}
interface Target {
  t: WebGLTexture
  f: WebGLFramebuffer
  w: number
  h: number
}
interface Instances {
  vao: WebGLVertexArrayObject
  b: WebGLBuffer
}
/** `c`: the finished picture, where it is laid over more pixels than it has */
type Targets = Record<"s" | "q" | "b" | "a" | "a2", Target> & { c?: Target }

/** The floor's pictures outlive a renderer that is rebuilt for more covers: what lies on the ground must not change
 *  while it is looked at. */
const floors = new WeakMap<WebGL2RenderingContext, WebGLTexture>()

/** Make every GL object. Called again after a lost context comes back. */
function build(gl: WebGL2RenderingContext, tileCount: number, layers: number) {
  const made: (() => void)[] = []
  const float = gl.getExtension("EXT_color_buffer_float")
  const HDR = float ? gl.R11F_G11F_B10F : gl.RGBA8
  // the scene's own picture says in its alpha where a wall's covers are
  const SCENE = float ? gl.RGBA16F : gl.RGBA8

  const sh = (type: number, source: string) => {
    const shader = gl.createShader(type)!
    gl.shaderSource(shader, source)
    gl.compileShader(shader)
    made.push(() => gl.deleteShader(shader))
    return shader
  }
  const prog = (v: string, f: string): Program => {
    const p = gl.createProgram()
    const a = sh(gl.VERTEX_SHADER, v)
    const b = sh(gl.FRAGMENT_SHADER, f)
    gl.attachShader(p, a)
    gl.attachShader(p, b)
    gl.linkProgram(p)
    made.push(() => gl.deleteProgram(p))
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
      throw new Error([gl.getProgramInfoLog(p), gl.getShaderInfoLog(a), gl.getShaderInfoLog(b)].join("\n"))
    }
    const u: Program["u"] = {}
    for (let i = 0, n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS) as number; i < n; i++) {
      const info = gl.getActiveUniform(p, i)!
      u[info.name.replace("[0]", "")] = [gl.getUniformLocation(p, info.name)!, info.type]
    }
    return { p, a, b, u }
  }
  const programs = {
    back: prog(S.VS_FULL, S.FS_BACK),
    tile: prog(S.VS_TILE, S.FS_TILE),
    spr: prog(S.VS_SPR, S.FS_SPR),
    quarter: prog(S.VS_FULL, S.FS_QUARTER),
    blm: prog(S.VS_FULL, S.FS_BLOOM),
    comp: prog(S.VS_FULL, S.FS_COMP),
    gls: prog(S.VS_GL, S.FS_GL),
    layer: prog(S.VS_FULL, S.FS_LAYER),
  }

  const texture = () => {
    const t = gl.createTexture()
    made.push(() => gl.deleteTexture(t))
    return t
  }
  const par = (T: number, min: number, wrap: number) => {
    gl.texParameteri(T, gl.TEXTURE_MIN_FILTER, min)
    gl.texParameteri(T, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.texParameteri(T, gl.TEXTURE_WRAP_S, wrap)
    gl.texParameteri(T, gl.TEXTURE_WRAP_T, wrap)
  }
  const arr = (size: number, n: number) => {
    const t = texture()
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, t)
    gl.texStorage3D(gl.TEXTURE_2D_ARRAY, Math.floor(Math.log2(size)) + 1, gl.RGBA8, size, size, n)
    par(gl.TEXTURE_2D_ARRAY, gl.LINEAR_MIPMAP_LINEAR, gl.CLAMP_TO_EDGE)
    return t
  }
  const thumbs = arr(144, layers)
  const hi = arr(440, HERO_LAYERS)
  const sharp = arr(SHARP_SIZE, SHARP_LAYERS)
  const aniso = gl.getExtension("EXT_texture_filter_anisotropic")
  const sharpAslant = (t: WebGLTexture) => {
    if (!aniso) return
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, t)
    gl.texParameterf(gl.TEXTURE_2D_ARRAY, aniso.TEXTURE_MAX_ANISOTROPY_EXT, 8)
  }
  sharpAslant(thumbs)
  sharpAslant(sharp)
  let floor = floors.get(gl)
  if (!floor) {
    floor = arr(144, FLOOR_LAYERS)
    made.pop() // not freed with the rest
    floors.set(gl, floor)
    sharpAslant(floor)
  }
  const onto = gl.createFramebuffer()
  made.push(() => gl.deleteFramebuffer(onto))

  const small = (w: number, h: number, d: Uint8Array | null, wrap: number) => {
    const t = texture()
    gl.bindTexture(gl.TEXTURE_2D, t)
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, w, h, 0, gl.RED, gl.UNSIGNED_BYTE, d)
    par(gl.TEXTURE_2D, gl.LINEAR, wrap)
    return t
  }
  let seed = 9
  const rnd = new Uint8Array(65536).map(() => ((seed = (seed * 48271) % 2147483647) >> 8) & 255)
  const noise = small(256, 256, rnd, gl.REPEAT)
  const env = small(64, 1, null, gl.CLAMP_TO_EDGE)

  const vertexArray = () => {
    const vao = gl.createVertexArray()
    made.push(() => gl.deleteVertexArray(vao))
    return vao
  }
  const buffer = (data: Float32Array): Instances => {
    const vao = vertexArray()
    const b = gl.createBuffer()
    made.push(() => gl.deleteBuffer(b))
    gl.bindVertexArray(vao)
    gl.bindBuffer(gl.ARRAY_BUFFER, b)
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW)
    for (const i of [0, 1]) {
      gl.enableVertexAttribArray(i)
      gl.vertexAttribPointer(i, 4, gl.FLOAT, false, 32, i * 16)
      gl.vertexAttribDivisor(i, 1)
    }
    gl.bindVertexArray(null)
    return { vao, b }
  }
  const wall = buffer(new Float32Array(tileCount * 8))
  const ground = buffer(new Float32Array(ROWS * COLS * STRIDE))
  const empty = vertexArray()

  const target = (w: number, h: number, fmt: number, mips: boolean): Target => {
    const t = gl.createTexture()
    const f = gl.createFramebuffer()
    gl.bindTexture(gl.TEXTURE_2D, t)
    gl.texStorage2D(gl.TEXTURE_2D, mips ? Math.floor(Math.log2(Math.max(w, h))) + 1 : 1, fmt, w, h)
    par(gl.TEXTURE_2D, mips ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR, gl.CLAMP_TO_EDGE)
    gl.bindFramebuffer(gl.FRAMEBUFFER, f)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0)
    return { t, f, w, h }
  }
  const drop = (t: Targets | null) => {
    if (!t) return
    for (const k of Object.values(t)) {
      gl.deleteTexture(k.t)
      gl.deleteFramebuffer(k.f)
    }
  }

  const free = () => {
    for (const d of made) d()
  }
  const ribbons = prog(S.VS_FULL, S.AURORAS.ribbons)
  const auroras: Partial<Record<S.Aurora, Program>> = { ribbons }
  // the others are made when somebody first wants them; a chip that cannot draw one keeps the ribbons
  const aurora = (name: S.Aurora): Program => {
    let made = auroras[name]
    if (!made) {
      try {
        made = prog(S.VS_FULL, S.AURORAS[name])
      } catch (e) {
        console.warn(`this graphics chip cannot draw the aurora "${name}"`, e)
        made = ribbons
      }
      auroras[name] = made
    }
    return made
  }
  return { HDR, SCENE, programs, aurora, thumbs, hi, sharp, floor, onto, noise, env, wall, ground, empty, target, drop, free }
}

export function createRoom(
  canvas: HTMLCanvasElement,
  tileCount: number,
  wantedLayers: number,
  options: RoomOptions = {},
): Room | null {
  const context = canvas.getContext("webgl2", {
    alpha: false,
    antialias: false,
    depth: false,
    powerPreference: "default",
  })
  if (!context) return null
  const gl: WebGL2RenderingContext = context
  const info = gl.getExtension("WEBGL_debug_renderer_info")
  const who = String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER))
  // drawn by the processor: plain covers are faster
  if (/llvmpipe|softpipe|swiftshader|software/i.test(who) && !options.allowSoftware) return null

  const layers = Math.max(1, Math.min(wantedLayers, gl.getParameter(gl.MAX_ARRAY_TEXTURE_LAYERS) as number))
  const tiles = Math.max(1, tileCount)
  let res = build(gl, tiles, layers)
  let W = 0
  let H = 0
  let D = 0
  /** pixels of the canvas for each of the page */
  let O = 0
  let T: Targets | null = null
  let skyOK = false
  let tick = 0
  let lost = false

  const onLost = (event: Event) => {
    event.preventDefault() // ask for the context back
    lost = true
  }
  const onRestored = () => {
    // everything made before is gone with the old context
    floors.delete(gl)
    res = build(gl, tiles, layers)
    T = null
    W = H = D = O = 0
    skyOK = false
    lost = false
    options.onRestore?.()
  }
  canvas.addEventListener("webglcontextlost", onLost)
  canvas.addEventListener("webglcontextrestored", onRestored)

  const set = (program: Program, o: Record<string, Uniform>) => {
    for (const k in o) {
      const e = program.u[k]
      if (!e) continue
      const [location, type] = e
      const v = o[k]
      if (type === gl.FLOAT) {
        if (typeof v === "number") gl.uniform1f(location, v)
        else gl.uniform1fv(location, v)
      } else if (type === gl.FLOAT_VEC2) gl.uniform2fv(location, v as number[])
      else if (type === gl.FLOAT_VEC3) gl.uniform3fv(location, v as number[])
      else if (type === gl.FLOAT_VEC4) gl.uniform4fv(location, v as number[])
      else gl.uniform1i(location, v as number)
    }
  }
  const put = (t: WebGLTexture, layer: number, source: HTMLCanvasElement) => {
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, t)
    gl.texSubImage3D(
      gl.TEXTURE_2D_ARRAY, 0, 0, 0, layer, source.width, source.height, 1, gl.RGBA, gl.UNSIGNED_BYTE, source,
    )
  }
  const mip = (t: WebGLTexture) => {
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, t)
    gl.generateMipmap(gl.TEXTURE_2D_ARRAY)
  }

  function size(w: number, h: number, d: number, out = d) {
    if (lost || (w === W && h === H && d === D && out === O && T)) return
    W = w
    H = h
    D = d
    O = out
    // at least 8 px, so that the eighth-size bloom target exists even in a window of no size
    const px = (length: number, each: number) => Math.max(8, Math.round(length * each))
    const w2 = px(w, d)
    const h2 = px(h, d)
    canvas.width = px(w, out)
    canvas.height = px(h, out)
    gl.activeTexture(gl.TEXTURE0)
    res.drop(T)
    const { target, HDR, SCENE } = res
    const sky = skySize(w2)
    T = {
      s: target(w2, h2, SCENE, false),
      q: target(w2 >> 2, h2 >> 2, HDR, true),
      b: target(w2 >> 3, h2 >> 3, HDR, false),
      a: target(sky.w, sky.h, HDR, true),
      a2: target(sky.w, sky.h, HDR, true),
      ...(out !== d && { c: target(w2, h2, gl.RGBA8, false) }),
    }
    skyOK = false
  }

  const bind = (n: number, t: WebGLTexture) => {
    gl.activeTexture(gl.TEXTURE0 + n)
    gl.bindTexture(gl.TEXTURE_2D, t)
  }
  const into = (t: Target | null) => {
    gl.bindFramebuffer(gl.FRAMEBUFFER, t ? t.f : null)
    gl.viewport(0, 0, t ? t.w : canvas.width, t ? t.h : canvas.height)
  }
  const full = () => gl.drawArrays(gl.TRIANGLES, 0, 3)
  const quad = () => gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)

  function draw(f: RoomFrame) {
    if (lost || !T) return
    const { programs: p, noise, env, empty, wall, ground, thumbs, floor, hi, sharp } = res
    const R = [T.s.w, T.s.h]

    const base = { ...f.u, uNoise: 2, uSky: 1, uEnv: 3, uSkyLod: Math.log2(T.a.w / SKY_MIN) }
    bind(2, noise)
    gl.disable(gl.BLEND)
    gl.bindVertexArray(empty)
    if (f.sky || !skyOK) {
      const keep = skyOK ? 0.82 : 0
      skyOK = true
      bind(3, env)
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 64, 1, gl.RED, gl.UNSIGNED_BYTE, f.env)
      ;[T.a, T.a2] = [T.a2, T.a]
      bind(1, T.a2.t)
      into(T.a)
      const aur = res.aurora(f.aurora)
      gl.useProgram(aur.p)
      set(aur, { ...base, uSize: [T.a.w, T.a.h], uAsp: W / H, uPrev: 1, uTick: tick++ % 512, uKeep: keep })
      full()
      bind(1, T.a.t)
      gl.generateMipmap(gl.TEXTURE_2D)
    }
    bind(1, T.a.t)
    into(T.s)
    gl.useProgram(p.back.p)
    const [k, ox, oy] = f.u.uView as number[]
    set(p.back, { ...base, uRes: R, uF: f.u.uF * D, uView: [k, ox * D, oy * D], uHor2: [f.rim[0] * D, f.rim[1]], uAur: f.skyLight })
    full()

    // what stands on the ground leaves the alpha as it is, what stands before it writes there
    const onGround = () => gl.blendFuncSeparate(gl.ONE, gl.ONE_MINUS_SRC_ALPHA, gl.ZERO, gl.ONE)
    const before = () => gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
    gl.enable(gl.BLEND)
    gl.activeTexture(gl.TEXTURE4)
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, sharp)
    gl.activeTexture(gl.TEXTURE0)
    gl.useProgram(p.tile.p)
    set(p.tile, { ...base, uRes: [W, H], uArr: 0, uSharp: 4, uDpr: D, uTilt: [0, 0], uBeat: f.beat, uHead: f.head })
    if (f.fieldFade > 0.003) {
      onGround()
      gl.bindVertexArray(ground.vao)
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, floor)
      set(p.tile, { uFade: f.fieldFade, uFog: f.around ? 6500 : 1700, uMir: f.hor, uRim: f.hor, uRoll: [f.floor.roll % DEPTH, DEPTH] })
      const [left, near] = f.floor.at
      // in a wide window the floor ends well below the horizon: where the fog is thin the same covers lie again behind
      // these and beside them
      const more = f.around && W > 600
      for (const far of more ? [1, 0] : [0]) {
        for (const side of more ? [-1, 1, 0] : [0]) {
          set(p.tile, { uCopy: [left + side * COLS * CELL, near - far * DEPTH] })
          gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, ROWS * COLS)
        }
      }
    }
    if (f.wallFade > 0.003 && f.count) {
      before()
      gl.bindVertexArray(wall.vao)
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, thumbs)
      gl.bindBuffer(gl.ARRAY_BUFFER, wall.b)
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, f.tiles, 0, f.count * 8)
      set(p.tile, { ...f.wall, uTilt: f.tilt, uFade: f.wallFade, uFog: 1e5, uCopy: [0, 0], uRoll: [0, 0] })
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, f.count)
    }
    onGround()
    if (f.sprites.length) {
      gl.bindVertexArray(empty)
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, hi)
      gl.useProgram(p.spr.p)
      set(p.spr, { uRes: [W, H], uHi: 0 })
      for (const s of f.sprites) {
        if (s.refl > 0.01) {
          set(p.spr, { uBox: [s.x, s.y + s.s, s.s, -1], uM: 2, uLayer: s.layer, uA: s.a, uL: s.l, uRefl: s.refl, uGlow: 0, uWide: 1, uTint: s.tint })
          quad()
        }
      }
      for (const s of f.sprites) {
        if (s.over) before()
        set(p.spr, { uBox: [s.x, s.y, s.s, 1], uM: s.glow > 0.02 ? 220 : 60, uWide: s.wide ?? 1, uLayer: s.layer, uA: s.a, uL: s.l, uRefl: 0, uGlow: s.glow, uTint: s.tint })
        quad()
        if (s.over) onGround()
      }
    }

    gl.disable(gl.BLEND)
    gl.bindVertexArray(empty)
    bind(0, T.s.t)
    // the sky alone is darker than what glows: it needs neither the small copy nor the glow
    const glow = f.bloom > 0.003 && (f.sprites.length > 0 || f.fieldFade > 0.003 || (f.wallFade > 0.003 && f.count > 0))
    const glass = f.glass.length > 0
    if (glow || glass) {
      into(T.q)
      gl.useProgram(p.quarter.p)
      bind(0, T.s.t)
      set(p.quarter, { uS: 0, uSize: [T.q.w, T.q.h] })
      full()
      bind(1, T.q.t)
      gl.generateMipmap(gl.TEXTURE_2D)
    }
    if (glow) {
      into(T.b)
      gl.useProgram(p.blm.p)
      set(p.blm, { uH: 1, uStart: 1, uSize: [T.b.w, T.b.h], uRes: R, uThr: f.thr, uWide: 1 })
      full()
      bind(3, T.b.t)
    }
    into(T.c ?? null)
    gl.useProgram(p.comp.p)
    set(p.comp, { uS: 0, uB: 3, uRes: R, uBloom: glow ? f.bloom : 0, uK: D, uShore: [f.shore[0] * D, f.shore[1] * D, f.shore[2]], uLand: f.land, uList: [f.list[0] * D, f.list[1] * D, f.list[2], f.list[3] * D], uWater: [f.hor * D, f.around ? 1 : 0] })
    full()
    if (T.c) {
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, T.c.f)
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null)
      gl.blitFramebuffer(0, 0, T.c.w, T.c.h, 0, 0, canvas.width, canvas.height, gl.COLOR_BUFFER_BIT, gl.LINEAR)
      into(null)
    }
    if (!glass) return
    gl.enable(gl.BLEND)
    gl.useProgram(p.gls.p)
    bind(0, T.s.t)
    set(p.gls, { uS: 0, uH: 1, uStart: 1, uRes: [canvas.width, canvas.height], uK: O, uWide: O / D, uTint: f.tint, uLens: f.lens })
    for (const b of f.glass) {
      set(p.gls, { uG: [b.x * O, b.y * O, b.w * O, b.h * O], uGp: [b.rx * O, b.frost, b.a, b.n], uRy: b.ry * O })
      quad()
    }
  }

  return {
    layers,
    size,
    draw,
    thumb: (layer, source) => {
      if (!lost && layer < layers) put(res.thumbs, layer, source)
    },
    thumbsDone: () => {
      if (!lost) mip(res.thumbs)
    },
    cover: (layer, source) => {
      if (lost) return
      put(res.hi, layer, source)
    },
    coversDone: () => {
      if (!lost) mip(res.hi)
    },
    sharp: (layer, source) => {
      if (!lost) put(res.sharp, layer, source)
    },
    sharpDone: () => {
      if (!lost) mip(res.sharp)
    },
    floorPicture: (floorLayer, wallLayer) => {
      if (lost || wallLayer >= layers) return
      // drawn, not copied: on Android's emulator copyTexSubImage3D and blitFramebuffer leave the layer empty, without an error
      gl.bindFramebuffer(gl.FRAMEBUFFER, res.onto)
      gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, res.floor, 0, floorLayer)
      gl.viewport(0, 0, 144, 144)
      gl.disable(gl.BLEND)
      gl.bindVertexArray(res.empty)
      gl.activeTexture(gl.TEXTURE0)
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, res.thumbs)
      gl.useProgram(res.programs.layer.p)
      set(res.programs.layer, { uArr: 0, uLayer: wallLayer })
      full()
      gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    },
    floorDone: () => {
      if (!lost) mip(res.floor)
    },
    floorRow: (row, data) => {
      if (lost) return
      gl.bindBuffer(gl.ARRAY_BUFFER, res.ground.b)
      gl.bufferSubData(gl.ARRAY_BUFFER, row * COLS * STRIDE * 4, data)
    },
    dispose: (keepFloor) => {
      canvas.removeEventListener("webglcontextlost", onLost)
      canvas.removeEventListener("webglcontextrestored", onRestored)
      if (lost) return
      if (!keepFloor) {
        gl.deleteTexture(res.floor)
        floors.delete(gl)
      }
      res.drop(T)
      T = null
      res.free()
    },
  }
}
