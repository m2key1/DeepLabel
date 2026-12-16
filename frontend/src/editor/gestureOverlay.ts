import type { PageDetail, Region, Ring } from '../api'

export interface RegionOverlay {
  updated: Map<number, Region>
  deleted: Set<number>
}

export interface LineEraseOverlay {
  updated: Map<number, Ring>
  deleted: Set<number>
}

/** Transient live drag/erase preview applied after EditQueue.view so in-flight queued edits
 *  never shadow the active gesture and cancelling never mutates base state. */
export function applyRegionOverlay(regions: Region[], overlay: RegionOverlay | null): Region[] {
  if (!overlay || (overlay.updated.size === 0 && overlay.deleted.size === 0)) return regions
  const next: Region[] = []
  let changed = false
  for (const r of regions) {
    if (overlay.deleted.has(r.id)) {
      changed = true
      continue
    }
    const replacement = overlay.updated.get(r.id)
    if (replacement) {
      changed = true
      next.push(replacement)
    } else {
      next.push(r)
    }
  }
  return changed ? next : regions
}

/** Transient live eraser preview for PageViewerPage lines applied after EditQueue.view. */
export function applyLineEraseOverlay(page: PageDetail | null, overlay: LineEraseOverlay | null): PageDetail | null {
  if (!page || !overlay || (overlay.updated.size === 0 && overlay.deleted.size === 0)) return page
  let changed = false
  const elements = page.elements.map((el) => {
    let elChanged = false
    const lines = []
    for (const line of el.lines) {
      if (overlay.deleted.has(line.id)) {
        elChanged = true
        continue
      }
      const polygon = overlay.updated.get(line.id)
      if (polygon) {
        elChanged = true
        lines.push({ ...line, polygon })
      } else {
        lines.push(line)
      }
    }
    if (elChanged) changed = true
    return elChanged ? { ...el, lines } : el
  })
  return changed ? { ...page, elements } : page
}
