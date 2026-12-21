import { describe, expect, it } from 'vitest'
import type { Bbox } from '../../api'
import type { Ring } from './core'
import { fitRings, frameOf, moveRings, scaledFrame, turnRings } from './group'

const near = (rings: Ring[], digits = 6) =>
  rings.map((ring) => ring.map(([x, y]) => [Number(x.toFixed(digits)), Number(y.toFixed(digits))]))
const nearBox = (box: Bbox, digits = 6) => box.map((v) => Number(v.toFixed(digits)))

const LEFT: Ring = [[0.1, 0.2], [0.3, 0.2], [0.3, 0.3], [0.1, 0.3]]
const RIGHT: Ring = [[0.4, 0.25], [0.5, 0.25], [0.45, 0.4]]

describe('a gathered set worked on as one', () => {
  it('is framed by the upright box around every outline', () => {
    expect(frameOf([LEFT, RIGHT])).toEqual([0.1, 0.2, 0.5, 0.4])
  })

  it('moves every outline by the same step', () => {
    expect(near(moveRings([LEFT, RIGHT], 0.2, 0.1))).toEqual([
      [[0.3, 0.3], [0.5, 0.3], [0.5, 0.4], [0.3, 0.4]],
      [[0.6, 0.35], [0.7, 0.35], [0.65, 0.5]],
    ])
  })

  it('moves no further than the page lets the whole frame go', () => {
    // The frame's right edge is at 0.5, so 0.5 is as far right as it can go.
    expect(near(moveRings([LEFT, RIGHT], 0.9, -0.5))).toEqual([
      [[0.6, 0], [0.8, 0], [0.8, 0.1], [0.6, 0.1]],
      [[0.9, 0.05], [1, 0.05], [0.95, 0.2]],
    ])
  })

  it('scales from the handle dragged, freely or keeping the proportions', () => {
    const frame: Bbox = [0.1, 0.1, 0.5, 0.5]
    expect(nearBox(scaledFrame(frame, 'se', [0.7, 0.9], false))).toEqual([0.1, 0.1, 0.7, 0.9])
    // Kept: the larger of the two stretches (0.8 / 0.4 = 2) both ways, from the far corner.
    expect(nearBox(scaledFrame(frame, 'se', [0.7, 0.9], true))).toEqual([0.1, 0.1, 0.9, 0.9])
    expect(nearBox(scaledFrame(frame, 'nw', [0, 0.3], false))).toEqual([0, 0.3, 0.5, 0.5])
    // A side grows its own way and, kept, the other way about the middle: 1.5 times 0.4.
    expect(nearBox(scaledFrame(frame, 'e', [0.7, 0.2], true))).toEqual([0.1, 0, 0.7, 0.6])
  })

  it('never reaches past the page by a rounding error', () => {
    // Grown about its middle, 0.3 - 0.6000000000000001 / 2 is a hair below zero.
    const [, top] = scaledFrame([0.1, 0.1, 0.5, 0.5], 'e', [0.7, 0.2], true)
    expect(top).toBe(0)
  })

  it('keeps the proportions no larger than the page allows', () => {
    // Twice as wide is wanted, but there is room below for only 0.4 / 0.3 times the height.
    expect(nearBox(scaledFrame([0.1, 0.6, 0.5, 0.9], 'se', [0.9, 0.95], true)))
      .toEqual(nearBox([0.1, 0.6, 0.1 + 0.4 * (0.4 / 0.3), 1]))
  })

  it('carries every outline from the old frame into the new one', () => {
    expect(near(fitRings([LEFT, RIGHT], [0.1, 0.2, 0.5, 0.4], [0.1, 0.2, 0.9, 0.6]))).toEqual([
      [[0.1, 0.2], [0.5, 0.2], [0.5, 0.4], [0.1, 0.4]],
      [[0.7, 0.3], [0.9, 0.3], [0.8, 0.6]],
    ])
  })

  it('turns every outline about one point, and refuses a turn that leaves the page', () => {
    expect(near(turnRings([[[0.6, 0.5], [0.7, 0.5], [0.7, 0.6]]], [0.5, 0.5], 90, 1)!))
      .toEqual([[[0.5, 0.6], [0.5, 0.7], [0.4, 0.7]]])
    expect(near(turnRings([[[0.95, 0.5], [0.99, 0.5], [0.99, 0.55]]], [0.5, 0.5], 180, 1)!))
      .toEqual([[[0.05, 0.5], [0.01, 0.5], [0.01, 0.45]]])
    expect(turnRings([[[0.1, 0.1], [0.2, 0.1], [0.2, 0.2]]], [0.5, 0.5], 45, 1)).toBeNull()
  })
})
