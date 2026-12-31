import type { Bbox } from '../../api'
import { pointInRing } from './core'
import type { Pt, Ring } from './core'
import { boxRing } from './quad'

/** How close, in screen pixels, a shape comes to the one being worked on before it steps back. */
export const NEAR_PX = 24
export const DIMMED_OPACITY = 0.35

/** Whether two bounds come within a margin of each other, given per axis. */
export const boundsNear = (a: Bbox, b: Bbox, mx: number, my: number) =>
  a[0] - mx <= b[2] && b[0] - mx <= a[2] && a[1] - my <= b[3] && b[1] - my <= a[3]

const side = (a: Pt, b: Pt, p: Pt) => Math.sign((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]))

const crosses = (a: Pt, b: Pt, c: Pt, d: Pt) => side(a, b, c) !== side(a, b, d) && side(c, d, a) !== side(c, d, b)

/** Whether a closed ring and a box share any point, one inside the other included. */
export function ringTouchesBox(ring: Ring, box: Bbox): boolean {
  if (ring.some(([x, y]) => x >= box[0] && x <= box[2] && y >= box[1] && y <= box[3])) return true
  const corners = boxRing(box)
  return pointInRing(corners[0], ring) || ring.some((a, i) => {
    const b = ring[(i + 1) % ring.length]
    return corners.some((c, j) => crosses(a, b, c, corners[(j + 1) % 4]))
  })
}
