import { describe, expect, it } from 'vitest'
import type { PageDetail, Region, Ring } from '../api'
import { EditQueue } from './editQueue'
import { applyLineEraseOverlay, applyRegionOverlay } from './gestureOverlay'
import type { LineEraseOverlay, RegionOverlay } from './gestureOverlay'
import { RevisionBook } from './guardedSave'
import { tileEdit } from './tileEdits'

const baseRegion = (id: number, x = 0.1): Region => ({
  id,
  order_idx: 0,
  class_id: 1,
  class_name: 'Field',
  points: [[x, 0.1], [x + 0.2, 0.1], [x + 0.2, 0.3]],
  holes: [],
  kind: 'polygon',
  checked: false,
  revision: 1,
})

describe('gestureOverlay', () => {
  it('overlays dragged and erased regions after EditQueue without being shadowed by queued edits', () => {
    const queue = new EditQueue<Region[]>({ onRefused: () => undefined, onIdle: () => undefined })
    const book = new RevisionBook()
    const base = [baseRegion(1, 0.1)]
    // Queue an earlier move (0.1 -> 0.2) that has not yet been absorbed into baseRegions.
    const queuedPts: Ring = [[0.2, 0.1], [0.4, 0.1], [0.4, 0.3]]
    queue.push(tileEdit({ pageId: 10, book, className: () => 'Field', drawsChecked: false }, {
      patch: [{ region: base[0], points: queuedPts, holes: [] }],
    }, 'Move 1'))
    // Queue a brand-new temporary-ID region (-1) that does not exist in baseRegions at all.
    queue.push(tileEdit({ pageId: 10, book, className: () => 'Field', drawsChecked: false }, {
      create: [{ temp: -1, class_id: 1, points: [[0.5, 0.5], [0.7, 0.5], [0.7, 0.7]] }],
    }, 'Draw'))

    const queuedView = queue.view(base, 10)
    expect(queuedView.map((r) => r.id)).toEqual([1, -1])

    // Live drag moves region 1 further to 0.3 and deletes temp region -1 with the eraser.
    const dragged: Region = { ...queuedView[0], points: [[0.3, 0.1], [0.5, 0.1], [0.5, 0.3]] }
    const overlay: RegionOverlay = {
      updated: new Map([[1, dragged]]),
      deleted: new Set([-1]),
    }

    const shown = applyRegionOverlay(queuedView, overlay)
    expect(shown.map((r) => r.id)).toEqual([1])
    expect(shown[0].points).toEqual(dragged.points)
    // Clearing the overlay on cancel restores the queued view cleanly with no leaked temp ID in base.
    expect(applyRegionOverlay(queuedView, null).map((r) => r.id)).toEqual([1, -1])
    expect(base.map((r) => r.id)).toEqual([1])
  })

  it('overlays live line erases onto PageDetail without mutating basePage', () => {
    const page = {
      id: 5,
      elements: [{
        id: 10,
        lines: [
          { id: 100, polygon: [[0, 0], [1, 0], [1, 1]] },
          { id: -2, polygon: [[0.2, 0.2], [0.8, 0.2], [0.8, 0.4]] },
        ],
      }],
    } as unknown as PageDetail

    const overlay: LineEraseOverlay = {
      updated: new Map([[100, [[0.1, 0], [1, 0], [1, 1]]]]),
      deleted: new Set([-2]),
    }

    const shown = applyLineEraseOverlay(page, overlay)!
    expect(shown.elements[0].lines.map((l) => l.id)).toEqual([100])
    expect(shown.elements[0].lines[0].polygon).toEqual([[0.1, 0], [1, 0], [1, 1]])
    // Original page object is untouched so a failed persist leaves no corruption behind.
    expect(page.elements[0].lines.map((l) => l.id)).toEqual([100, -2])
  })
})
