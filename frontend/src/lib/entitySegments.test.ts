import { describe, expect, it } from 'vitest'
import type { EntitySpan } from '../api'
import { entitySegments } from './entitySegments'

const tag = (id: number, start: number, end: number, lines: [number, number] = [10, 10], placed = true) => ({
  id, start_line_id: lines[0], start_offset: start, end_line_id: lines[1], end_offset: end, placed,
}) as EntitySpan
const order = new Map([[10, 0], [11, 1]])
const shown = (text: string, line: number, tags: EntitySpan[]) => entitySegments(text, line, order, tags)
  .map((s) => [s.text, s.entities.map((e) => e.id), s.labelled.map((e) => e.id)])

describe('entitySegments', () => {
  it('shows a tag inside another under both, each labelled where it ends', () => {
    expect(shown('Friedrich von Wien kam', 0, [tag(2, 14, 18), tag(1, 0, 18)])).toEqual([
      ['Friedrich von ', [1], []], ['Wien', [1, 2], [1, 2]], [' kam', [], []],
    ])
  })

  it('labels a tag across lines on the line it starts on', () => {
    const across = [tag(1, 6, 6, [10, 11])]
    expect(shown('Franz Grill-', 0, across)).toEqual([['Franz ', [], []], ['Grill-', [1], [1]]])
    expect(shown('parzer kam', 1, across)).toEqual([['parzer', [1], []], [' kam', [], []]])
  })

  it('counts a character outside the basic plane as one', () => {
    expect(shown('\u{1d51e} von Wien', 0, [tag(1, 6, 10)])).toEqual([['\u{1d51e} von ', [], []], ['Wien', [1], [1]]])
  })

  it('leaves a tag whose text is gone out of the line', () => {
    expect(shown('nach Graz', 0, [tag(1, 0, 4, [10, 10], false)])).toEqual([['nach Graz', [], []]])
  })
})
