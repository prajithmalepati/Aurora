/* A part of the scene's picture, made small by the graphics chip, for what shows it run together. Drawn into a small 2D
   canvas the same picture is fetched whole and waited for, which took a phone 45 ms with every frame. Here only the small
   one is fetched, when it is ready: a frame or two late, which nobody sees in frosted glass. */

interface Sheet {
  f: WebGLFramebuffer
  r: WebGLRenderbuffer
  w: number
  h: number
}

export interface Shrinker {
  /** Call while the scene's picture can be read. `cut`: x, y, width and height in its pixels; then the size wanted. */
  take(scene: HTMLCanvasElement, cut: number[], wide: number, high: number): void
  stop(): void
}

export function shrinker(got: (picture: ImageData) => void): Shrinker {
  let gl: WebGL2RenderingContext | null = null
  /** each half as large as the one before, the last of the size wanted */
  let sheets: Sheet[] = []
  let buffer: WebGLBuffer | null = null
  let fence: WebGLSync | null = null
  let frame = 0
  /** a picture was taken while the one before was still on its way */
  let newer = false

  const forget = () => {
    cancelAnimationFrame(frame)
    if (gl) {
      for (const s of sheets) {
        gl.deleteFramebuffer(s.f)
        gl.deleteRenderbuffer(s.r)
      }
      gl.deleteBuffer(buffer)
      gl.deleteSync(fence)
    }
    sheets = []
    buffer = fence = null
    newer = false
  }

  const make = (gl: WebGL2RenderingContext, wide: number, high: number, halvings: number) => {
    forget()
    for (let n = halvings; n >= 0; n--) {
      const sheet = { f: gl.createFramebuffer(), r: gl.createRenderbuffer(), w: wide << n, h: high << n }
      gl.bindRenderbuffer(gl.RENDERBUFFER, sheet.r)
      gl.renderbufferStorage(gl.RENDERBUFFER, gl.RGBA8, sheet.w, sheet.h)
      gl.bindFramebuffer(gl.FRAMEBUFFER, sheet.f)
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, sheet.r)
      sheets.push(sheet)
    }
    buffer = gl.createBuffer()
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buffer)
    // as STREAM_READ the browser has a copy ready; of any other kind a phone waited 6 ms. Chrome on Windows warns of it
    // in the console and is as fast all the same
    gl.bufferData(gl.PIXEL_PACK_BUFFER, wide * high * 4, gl.STREAM_READ)
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null)
  }

  const send = (gl: WebGL2RenderingContext) => {
    const last = sheets.at(-1)!
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, last.f)
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buffer)
    gl.readPixels(0, 0, last.w, last.h, gl.RGBA, gl.UNSIGNED_BYTE, 0)
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null)
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0)
    gl.flush()
    frame = requestAnimationFrame(() => collect(gl))
  }

  const collect = (gl: WebGL2RenderingContext) => {
    if (gl.isContextLost()) return forget()
    if (gl.clientWaitSync(fence!, 0, 0) === gl.TIMEOUT_EXPIRED) {
      frame = requestAnimationFrame(() => collect(gl))
      return
    }
    gl.deleteSync(fence)
    fence = null
    const { w, h } = sheets.at(-1)!
    const picture = new ImageData(w, h)
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buffer)
    gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, picture.data)
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null)
    if (newer) {
      newer = false
      send(gl)
    }
    got(picture)
  }

  return {
    take(scene, [x, y, w, h], wide, high) {
      const now = scene.getContext("webgl2")
      if (now !== gl) forget()
      gl = now
      if (!gl || gl.isContextLost()) return
      const halvings = Math.max(0, Math.ceil(Math.log2(Math.max(w / wide, h / high))) - 1)
      const last = sheets.at(-1)
      if (!last || last.w !== wide || last.h !== high || sheets.length !== halvings + 1) make(gl, wide, high, halvings)
      // WebGL counts from the bottom up: the first copy turns the picture round
      const right = Math.min(x + w, scene.width)
      const bottom = Math.max(0, scene.height - y - h)
      let from: WebGLFramebuffer | null = null
      let cut = [x, bottom, right, scene.height - y]
      for (const s of sheets) {
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, from)
        gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, s.f)
        const to = from ? [0, 0, s.w, s.h] : [0, s.h, s.w, 0]
        gl.blitFramebuffer(cut[0], cut[1], cut[2], cut[3], to[0], to[1], to[2], to[3], gl.COLOR_BUFFER_BIT, gl.LINEAR)
        from = s.f
        cut = [0, 0, s.w, s.h]
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, null)
      if (fence) newer = true
      else send(gl)
    },
    stop: forget,
  }
}
