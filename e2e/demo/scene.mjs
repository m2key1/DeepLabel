import { spawn } from 'node:child_process'
import { once } from 'node:events'

const FPS = 60
const FADE = 140
const wait = (ms) => new Promise((done) => setTimeout(done, ms))

/** A demo built as a film is: the app is photographed once per state, and the pointer, the camera
 *  and the fades between states are drawn afterwards, so every frame falls where it should. */
export class Scene {
  time = 0
  states = []
  moves = []
  cameras = []
  keys = []
  taps = []

  constructor(page) {
    this.page = page
    this.size = page.viewportSize()
    this.pointer = { x: this.size.width * 0.62, y: this.size.height * 0.8 }
    this.whole = { x: this.size.width / 2, y: this.size.height / 2, zoom: 1 }
    this.start = { ...this.pointer }
    this.view = this.whole
  }

  /** Shows the app as it looks now, from this moment or `early` ms before it. Text that changes
   *  needs a `fade` of 0, or the old and the new letters blur into each other. */
  async show(settle = 350, { early = 0, fade = FADE } = {}) {
    await wait(settle)
    const png = await this.page.screenshot({ caret: 'initial' })
    this.states.push({ at: Math.max(0, this.time - early), fade, png: png.toString('base64') })
  }

  hold(ms) {
    this.time += ms
  }

  /** Glides the pointer; the farther, the longer, as a hand does. */
  async moveTo(x, y) {
    const distance = Math.hypot(x - this.pointer.x, y - this.pointer.y)
    const lasts = Math.min(950, 320 + distance * 0.9)
    this.moves.push({ from: this.pointer, to: { x, y }, at: this.time, lasts })
    this.pointer = { x, y }
    this.time += lasts
    await this.page.mouse.move(x, y, { steps: 5 })
    await this.show(250, { early: 130 })
  }

  /** One step of a drag with the button already down. */
  async drag(x, y) {
    this.moves.push({ from: this.pointer, to: { x, y }, at: this.time, lasts: 70, steady: true })
    this.pointer = { x, y }
    this.time += 70
    await this.page.mouse.move(x, y)
    await this.show(60, { fade: 0 })
  }

  async click(settle = 400) {
    this.taps.push({ ...this.pointer, at: this.time })
    await this.page.mouse.click(this.pointer.x, this.pointer.y)
    this.hold(90)
    await this.show(settle)
  }

  async tap(x, y) {
    this.taps.push({ x, y, at: this.time, finger: true })
    this.hold(160)
    await this.page.touchscreen.tap(x, y)
    await this.show(700)
  }

  /** Moves the camera while the rest goes on; without a target it draws back to the whole screen. */
  lookAt(target, lasts = 900) {
    const { width, height } = this.size
    const zoom = target?.zoom ?? 1
    const within = (value, side) => Math.min(side - side / zoom / 2, Math.max(side / zoom / 2, value))
    const to = target ? { x: within(target.x, width), y: within(target.y, height), zoom } : this.whole
    this.cameras.push({ from: this.view, to, at: this.time, lasts })
    this.view = to
  }

  async press(key, label) {
    if (label) this.keys.push({ label, at: this.time })
    await this.page.keyboard.press(key)
    await this.show(label ? 450 : 120, { fade: 0 })
  }

  async type(text, each = 110) {
    for (const letter of text) {
      await this.page.keyboard.type(letter)
      await this.show(80, { fade: 0 })
      this.hold(each)
    }
  }

  async render(browser, file, width) {
    const height = Math.round(width * this.size.height / this.size.width / 2) * 2
    const studio = await browser.newPage()
    const { states, moves, cameras, keys, taps, start, whole, size } = this
    const touch = taps.some((tap) => tap.finger)
    await studio.evaluate(prepare, { states, moves, cameras, keys, taps, start, whole, size, touch, width, height, length: this.time })
    const encoder = spawn('ffmpeg', ['-v', 'error', '-y', '-f', 'image2pipe', '-c:v', 'png', '-framerate', String(FPS), '-i', '-',
      '-vf', 'scale=out_color_matrix=bt709:out_range=pc,format=yuv420p', '-color_range', 'pc', '-colorspace', 'bt709',
      '-color_primaries', 'bt709', '-color_trc', 'iec61966-2-1',
      '-c:v', 'libsvtav1', '-preset', '5', '-crf', '40', '-g', '9999', '-loop', '0', file], { stdio: ['pipe', 'inherit', 'inherit'], env: { ...process.env, SVT_LOG: '1' } })
    const frames = Math.ceil(this.time / 1000 * FPS)
    let held
    for (let i = 0; i < frames; i++) {
      const frame = await studio.evaluate((at) => window.draw(at), i * 1000 / FPS)
      if (frame) held = Buffer.from(frame, 'base64')
      if (!encoder.stdin.write(held)) await once(encoder.stdin, 'drain')
    }
    encoder.stdin.end()
    const [code] = await once(encoder, 'close')
    await studio.close()
    if (code) throw new Error(`ffmpeg ended with ${code}`)
    console.log(`${file}: ${(this.time / 1000).toFixed(1)} s, ${frames} frames`)
  }
}

/** Runs in the studio page: leaves `draw(at)`, which paints one moment and returns it as a PNG,
 *  or nothing when it looks like the moment before. */
async function prepare({ states, moves, cameras, keys, taps, start, whole, size, touch, width, height, length }) {
  const canvas = Object.assign(document.createElement('canvas'), { width, height })
  const ctx = canvas.getContext('2d')
  ctx.imageSmoothingQuality = 'high'
  const pictures = await Promise.all(states.map(async ({ png }) => {
    const image = new Image()
    image.src = `data:image/png;base64,${png}`
    await image.decode()
    return image
  }))
  const scale = width / size.width
  const share = (at, from, lasts) => Math.min(1, Math.max(0, (at - from) / lasts))
  const ease = (x) => (x < 0.5 ? 4 * x ** 3 : 1 - (2 - 2 * x) ** 3 / 2)
  const between = (a, b, x) => a + (b - a) * x
  const latest = (list, at) => list.findLast((item) => item.at <= at)
  const along = (move, at, rest) => {
    if (!move) return rest
    const passed = share(at, move.at, move.lasts)
    const x = move.steady ? passed : ease(passed)
    return Object.fromEntries(Object.keys(move.to).map((key) => [key, between(move.from[key], move.to[key], x)]))
  }
  let before
  window.draw = (at) => {
    const index = states.findLastIndex((state) => state.at <= at)
    const fade = index && states[index].fade ? share(at, states[index].at, states[index].fade) : 1
    const view = along(latest(cameras, at), at, whole)
    const hand = along(latest(moves, at), at, start)
    const key = latest(keys, at)
    const shown = key ? Math.min(share(at, key.at, 120), 1 - share(at, key.at + 1000, 250)) : 0
    const tap = latest(taps, at)
    const ring = tap ? share(at, tap.at, 480) : 1
    const loop = share(at, length - 350, 350)
    const moment = JSON.stringify([index, fade, view, hand, shown, ring, loop])
    if (moment === before) return null
    before = moment

    const w = size.width / view.zoom
    const h = size.height / view.zoom
    const left = view.x - w / 2
    const top = view.y - h / 2
    const paint = (picture, alpha, x = left, y = top, wide = w, high = h) => {
      const dense = picture.width / size.width
      ctx.globalAlpha = alpha
      ctx.drawImage(picture, x * dense, y * dense, wide * dense, high * dense, 0, 0, width, height)
    }
    if (fade < 1) paint(pictures[index - 1], 1)
    paint(pictures[index], fade)
    const place = ({ x, y }) => [(x - left) * view.zoom * scale, (y - top) * view.zoom * scale]
    if (ring < 1) {
      const [x, y] = place(tap)
      ctx.globalAlpha = (1 - ring) * (touch ? 0.6 : 0.45)
      ctx.fillStyle = '#0e6e62'
      ctx.beginPath()
      ctx.arc(x, y, (touch ? 14 + 16 * ring : 6 + 20 * ring) * scale * Math.sqrt(view.zoom), 0, 7)
      ctx.fill()
    }
    ctx.globalAlpha = 1
    if (!touch) {
      const [x, y] = place(hand)
      ctx.save()
      ctx.translate(x, y)
      ctx.scale(1.25 * scale * Math.sqrt(view.zoom), 1.25 * scale * Math.sqrt(view.zoom))
      const arrow = new Path2D('M0 0v16l4.2-3.8 2.7 6 2.8-1.2-2.7-5.9h5.8z')
      ctx.shadowColor = '#0005'
      ctx.shadowBlur = 5
      ctx.fillStyle = '#191c1b'
      ctx.fill(arrow)
      ctx.shadowColor = 'transparent'
      ctx.strokeStyle = '#fff'
      ctx.lineWidth = 1.3
      ctx.stroke(arrow)
      ctx.restore()
    }
    if (shown > 0) {
      ctx.globalAlpha = shown
      ctx.font = `600 ${20 * scale}px Arial, "Liberation Sans", sans-serif`
      const wide = ctx.measureText(key.label).width + 40 * scale
      const [x, y, high] = [(width - wide) / 2, height - 56 * scale, 42 * scale]
      ctx.fillStyle = '#191c1b'
      ctx.beginPath()
      ctx.roundRect(x, y, wide, high, 10 * scale)
      ctx.fill()
      ctx.fillStyle = '#fff'
      ctx.textBaseline = 'middle'
      ctx.fillText(key.label, x + 20 * scale, y + high / 2 + scale)
    }
    if (loop) paint(pictures[0], ease(loop), 0, 0, size.width, size.height)
    ctx.globalAlpha = 1
    return canvas.toDataURL('image/png').split(',')[1]
  }
}
