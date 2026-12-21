import type { Bbox } from '../../api'
import { clamp01 } from './core'
import type { Pt, Ring } from './core'
import { resizeBbox, turnedAbout } from './quad'

/** The upright box around every outline: the frame a gathered set is moved, scaled and turned by. */
export function frameOf(rings: Ring[]): Bbox {
  const points = rings.flat()
  const xs = points.map((p) => p[0])
  const ys = points.map((p) => p[1])
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]
}

const onPage = (rings: Ring[]): Ring[] => rings.map((ring) => ring.map(([x, y]): Pt => [clamp01(x), clamp01(y)]))

/** Every outline moved by the same step, held so the frame stays on the page. */
export function moveRings(rings: Ring[], dx: number, dy: number): Ring[] {
  const [x0, y0, x1, y1] = frameOf(rings)
  const stepX = Math.min(1 - x1, Math.max(-x0, dx))
  const stepY = Math.min(1 - y1, Math.max(-y0, dy))
  return onPage(rings.map((ring) => ring.map(([x, y]): Pt => [x + stepX, y + stepY])))
}

type Growth = 'from-start' | 'from-end' | 'about-middle'

/** The frame dragged by one of its eight handles. With `keepRatio` it grows the same both ways
 *  - by the larger of the two stretches, from the side or corner across from the handle and
 *  about the middle of a side not dragged - and no further than the page has room for. */
export function scaledFrame(frame: Bbox, handle: string, [x, y]: Pt, keepRatio: boolean): Bbox {
  const free = resizeBbox(frame, handle, x, y)
  if (!keepRatio) return free
  const [x0, y0, x1, y1] = frame
  const growthX: Growth = handle.includes('w') ? 'from-end' : handle.includes('e') ? 'from-start' : 'about-middle'
  const growthY: Growth = handle.includes('n') ? 'from-end' : handle.includes('s') ? 'from-start' : 'about-middle'
  const stretch = Math.max(
    growthX === 'about-middle' ? 0 : (free[2] - free[0]) / (x1 - x0),
    growthY === 'about-middle' ? 0 : (free[3] - free[1]) / (y1 - y0),
  )
  const room = (lo: number, hi: number, growth: Growth) =>
    growth === 'from-start' ? (1 - lo) / (hi - lo)
    : growth === 'from-end' ? hi / (hi - lo)
    : 2 * Math.min((lo + hi) / 2, 1 - (lo + hi) / 2) / (hi - lo)
  const scale = Math.min(stretch, room(x0, x1, growthX), room(y0, y1, growthY))
  const span = (lo: number, hi: number, growth: Growth): [number, number] => {
    const size = (hi - lo) * scale
    if (growth === 'from-start') return [lo, lo + size]
    if (growth === 'from-end') return [hi - size, hi]
    return [(lo + hi) / 2 - size / 2, (lo + hi) / 2 + size / 2]
  }
  const [nx0, nx1] = span(x0, x1, growthX)
  const [ny0, ny1] = span(y0, y1, growthY)
  return [clamp01(nx0), clamp01(ny0), clamp01(nx1), clamp01(ny1)]
}

/** Every outline carried from one frame into another. */
export function fitRings(rings: Ring[], from: Bbox, to: Bbox): Ring[] {
  const scaleX = (to[2] - to[0]) / (from[2] - from[0] || 1)
  const scaleY = (to[3] - to[1]) / (from[3] - from[1] || 1)
  return onPage(rings.map((ring) => ring.map(([x, y]): Pt =>
    [to[0] + (x - from[0]) * scaleX, to[1] + (y - from[1]) * scaleY])))
}

/** Every outline turned together about one point, in true angles; null where that would take
 *  any of them off the page, which the server would refuse. */
export function turnRings(rings: Ring[], center: Pt, degrees: number, aspect: number): Ring[] | null {
  const turned = rings.map((ring) => turnedAbout(ring, center, degrees, aspect))
  return turned.every((ring) => ring.every(([x, y]) => x >= 0 && x <= 1 && y >= 0 && y <= 1)) ? turned : null
}
