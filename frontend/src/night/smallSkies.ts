/* The same aurora as behind the pages, small, once per way of the light show. One GL picture is drawn for each and
   copied to its canvas, so three skies need one context. */
import type { RGB } from "./palette"
import { AURORAS, LIGHT, NOISE, VS_FULL, type Aurora } from "./shaders"
import type { Mode } from "./scene"

const W = 224
const H = 126
const SKY_W = 224
const SKY_H = 100
/** where the land begins, from below */
const GROUND = 0.26

const FS_SMALL = `#version 300 es
precision highp float; out vec4 o; uniform sampler2D uSky; uniform vec2 uRes; uniform float uShow,uBeat;
${NOISE}${LIGHT}
void main(){ vec2 p=gl_FragCoord.xy/uRes; float h=(p.y-${GROUND.toFixed(3)})/${(1 - GROUND).toFixed(3)};
  vec3 col=mix(vec3(.0068,.0082,.0145),vec3(.0024,.0030,.0062),clamp(h,0.,1.));
  if(h>0.){ vec3 S=texture(uSky,vec2(p.x,sqrt(clamp(h+.02,0.,1.)))).rgb*(.8+.5*uBeat); float l=dot(S,vec3(.2126,.7152,.0722)); col+=S*(.42/(.42+l))*uShow;
    vec3 R=pal(p.x*.85+.3*ns(vec2(p.x*3.,uT*.02)))*(.4+.8*ns(vec2(p.x*6.+uT*.04,uT*.03)));
    col+=R*exp(-h*(16.-8.*uBeat))*(.10+.42*uBeat*exp(-abs(p.x-.5)*5.))*uShow; }
  else col=vec3(.0025,.0028,.0040);
  col=col/(1.+col*.35); o=vec4(pow(col,vec3(1./2.2)),1.); }`

export interface SmallSkies {
  draw(mode: Mode, seconds: number, beat: number, sky: RGB[], into: HTMLCanvasElement): void
  dispose(): void
}

export function createSmallSkies(kind: Aurora): SmallSkies | null {
  const canvas = document.createElement("canvas")
  canvas.width = W * 2
  canvas.height = H * 2
  const gl = canvas.getContext("webgl2", { alpha: false, antialias: false, depth: false, preserveDrawingBuffer: true })
  if (!gl) return null
  const HDR = gl.getExtension("EXT_color_buffer_float") ? gl.R11F_G11F_B10F : gl.RGBA8

  const program = (fragment: string) => {
    const p = gl.createProgram()
    for (const [type, source] of [[gl.VERTEX_SHADER, VS_FULL], [gl.FRAGMENT_SHADER, fragment]] as const) {
      const shader = gl.createShader(type)!
      gl.shaderSource(shader, source)
      gl.compileShader(shader)
      gl.attachShader(p, shader)
    }
    gl.linkProgram(p)
    return p
  }
  const drawn = (p: WebGLProgram) => gl.getProgramParameter(p, gl.LINK_STATUS) as boolean
  let aurora = program(AURORAS[kind])
  // as behind the page: a chip that cannot draw it keeps the ribbons
  if (kind !== "ribbons" && !drawn(aurora)) aurora = program(AURORAS.ribbons)
  const page = program(FS_SMALL)
  if (!drawn(aurora) || !drawn(page)) return null

  const texture = (w: number, h: number, inner: number, format: number, type: number, data: ArrayBufferView | null, wrap: number) => {
    const t = gl.createTexture()
    gl.bindTexture(gl.TEXTURE_2D, t)
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
    gl.texImage2D(gl.TEXTURE_2D, 0, inner, w, h, 0, format, type, data)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap)
    return t
  }
  let seed = 9
  const grains = new Uint8Array(65536).map(() => ((seed = (seed * 48271) % 2147483647) >> 8) & 255)
  const noise = texture(256, 256, gl.R8, gl.RED, gl.UNSIGNED_BYTE, grains, gl.REPEAT)
  const env = texture(64, 1, gl.R8, gl.RED, gl.UNSIGNED_BYTE, new Uint8Array(64).fill(150), gl.CLAMP_TO_EDGE)
  const half = HDR === gl.RGBA8 ? ([gl.RGBA, gl.UNSIGNED_BYTE] as const) : ([gl.RGB, gl.HALF_FLOAT] as const)
  /** each way keeps its own last picture, which the next one is mixed with */
  const skies = new Map<Mode, { t: WebGLTexture; f: WebGLFramebuffer }[]>()
  const target = () => {
    const t = texture(SKY_W, SKY_H, HDR, half[0], half[1], null, gl.CLAMP_TO_EDGE)
    const f = gl.createFramebuffer()
    gl.bindFramebuffer(gl.FRAMEBUFFER, f)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0)
    return { t, f }
  }
  let tick = 0

  const bind = (n: number, t: WebGLTexture) => {
    gl.activeTexture(gl.TEXTURE0 + n)
    gl.bindTexture(gl.TEXTURE_2D, t)
  }
  const run = (p: WebGLProgram, floats: Record<string, number>, ints: Record<string, number>, size: [string, number, number], sky: RGB[]) => {
    gl.useProgram(p)
    const at = (name: string) => gl.getUniformLocation(p, name)
    for (const k in floats) gl.uniform1f(at(k), floats[k])
    for (const k in ints) gl.uniform1i(at(k), ints[k])
    gl.uniform2f(at(size[0]), size[1], size[2])
    gl.uniform3fv(at("uPal"), sky.flat())
  }

  return {
    draw(mode, seconds, beat, sky, into) {
      const known = skies.get(mode)
      const pair = known ?? [target(), target()]
      const [last, next] = pair
      skies.set(mode, [next, last])
      bind(2, noise)
      if (mode !== "off") {
        bind(3, env)
        // the first picture has nothing before it: a few at once take its grain away
        for (let i = known ? 1 : 12; i > 0; i--) {
          const [from, to] = skies.get(mode)!.slice().reverse()
          skies.set(mode, [to, from])
          bind(1, from.t)
          gl.bindFramebuffer(gl.FRAMEBUFFER, to.f)
          gl.viewport(0, 0, SKY_W, SKY_H)
          run(aurora, { uT: seconds, uAsp: 1.7, uTick: tick++ % 512, uKeep: 0.8 }, { uNoise: 2, uEnv: 3, uPrev: 1 }, ["uSize", SKY_W, SKY_H], sky)
          gl.drawArrays(gl.TRIANGLES, 0, 3)
        }
        bind(1, skies.get(mode)![0].t)
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, null)
      gl.viewport(0, 0, canvas.width, canvas.height)
      run(page, { uT: seconds, uShow: mode === "off" ? 0 : 1, uBeat: beat }, { uNoise: 2, uSky: 1 }, ["uRes", canvas.width, canvas.height], sky)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
      into.getContext("2d")!.drawImage(canvas, 0, 0, into.width, into.height)
    },
    dispose: () => gl.getExtension("WEBGL_lose_context")?.loseContext(),
  }
}

export const SMALL_SKY = { width: W * 2, height: H * 2, ground: GROUND }
