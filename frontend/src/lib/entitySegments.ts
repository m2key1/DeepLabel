import type { EntitySpan } from '../api'

/** A stretch of a line under the same tags, the outermost first, and those of them that
 *  carry their label here: where the tag ends on the line it starts on. */
export interface EntitySegment {
  text: string
  entities: EntitySpan[]
  labelled: EntitySpan[]
}

/** Offsets count whole characters, as the backend does, not UTF-16 units. */
export const characters = (text: string) => Array.from(text)

export function entitySegments(
  lineText: string,
  lineIdx: number,
  idxById: Map<number, number>,
  entities: EntitySpan[],
): EntitySegment[] {
  const chars = characters(lineText)
  if (chars.length === 0) return []
  const ranges = entities.flatMap((entity) => {
    const first = idxById.get(entity.start_line_id)
    const last = idxById.get(entity.end_line_id)
    if (!entity.placed || first === undefined || last === undefined || lineIdx < first || lineIdx > last) return []
    const start = lineIdx === first ? entity.start_offset : 0
    const end = lineIdx === last ? Math.min(entity.end_offset, chars.length) : chars.length
    return end > start ? [{ start, end, entity, labelled: lineIdx === first }] : []
  }).sort((a, b) => a.start - b.start || b.end - a.end || a.entity.id - b.entity.id)
  const cuts = [...new Set([0, chars.length, ...ranges.flatMap((r) => [r.start, r.end])])].sort((a, b) => a - b)
  return cuts.slice(0, -1).map((from, i) => {
    const to = cuts[i + 1]
    const over = ranges.filter((r) => r.start <= from && r.end >= to)
    return {
      text: chars.slice(from, to).join(''),
      entities: over.map((r) => r.entity),
      labelled: over.filter((r) => r.labelled && r.end === to).map((r) => r.entity),
    }
  })
}
