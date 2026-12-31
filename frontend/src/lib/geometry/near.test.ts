import { describe, expect, it } from 'vitest'
import { boundsNear, ringTouchesBox } from './near'
import type { Ring } from './core'

const WIDE_LINE: Ring = [[0.1, 0.2], [0.9, 0.2], [0.9, 0.25], [0.1, 0.25]]
const SLANTED: Ring = [[0.1, 0.1], [0.9, 0.5], [0.9, 0.55], [0.1, 0.15]]

describe('ringTouchesBox', () => {
  it('takes a line the box only crosses, with no corner of either inside the other', () => {
    expect(ringTouchesBox(WIDE_LINE, [0.4, 0.1, 0.5, 0.4])).toBe(true)
  })
  it('takes a line fully inside, and one the box lies within', () => {
    expect(ringTouchesBox(WIDE_LINE, [0, 0, 1, 1])).toBe(true)
    expect(ringTouchesBox(WIDE_LINE, [0.4, 0.21, 0.5, 0.24])).toBe(true)
  })
  it('leaves a line beside it', () => {
    expect(ringTouchesBox(WIDE_LINE, [0.4, 0.26, 0.5, 0.4])).toBe(false)
  })
  it('goes by the outline of a slanted line, not by its bounds', () => {
    expect(ringTouchesBox(SLANTED, [0.7, 0.1, 0.85, 0.2])).toBe(false)
    expect(ringTouchesBox(SLANTED, [0.45, 0.2, 0.55, 0.6])).toBe(true)
  })
})

describe('boundsNear', () => {
  it('measures the gap on each axis by its own margin', () => {
    expect(boundsNear([0.1, 0.1, 0.2, 0.2], [0.23, 0.1, 0.3, 0.2], 0.04, 0.01)).toBe(true)
    expect(boundsNear([0.1, 0.1, 0.2, 0.2], [0.23, 0.1, 0.3, 0.2], 0.02, 0.01)).toBe(false)
    expect(boundsNear([0.1, 0.1, 0.2, 0.2], [0.1, 0.23, 0.2, 0.3], 0.04, 0.01)).toBe(false)
  })
  it('counts one inside the other as near', () => {
    expect(boundsNear([0.4, 0.4, 0.5, 0.5], [0, 0, 1, 1], 0, 0)).toBe(true)
  })
})
