import type { Bbox } from '../../api'
import type { Pt, Ring } from './core'

// Safari rounds the area it repaints to 1/64 of an SVG unit. Were the page one unit wide, a
// shape under a sixty-fourth of it could round to nothing and stay unpainted as it is drawn.
const UNITS = 10_000

export const PAGE_VIEW = `0 0 ${UNITS} ${UNITS}`

export const inUnits = (fraction: number) => fraction * UNITS

export const ringPoints = (ring: Ring) => ring.map(([x, y]) => `${inUnits(x)},${inUnits(y)}`).join(' ')

export const boxAttrs = ([x0, y0, x1, y1]: Bbox) =>
  ({ x: inUnits(x0), y: inUnits(y0), width: inUnits(x1 - x0), height: inUnits(y1 - y0) })

export const segmentAttrs = ([from, to]: [Pt, Pt]) =>
  ({ x1: inUnits(from[0]), y1: inUnits(from[1]), x2: inUnits(to[0]), y2: inUnits(to[1]) })
