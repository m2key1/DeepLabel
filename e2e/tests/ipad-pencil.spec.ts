import type { Page } from '@playwright/test'
import { test, expect } from '../helpers/test'
import { getPageDetail, jobPageIds, seedCompletedJob, uniqueName } from '../helpers/api'
import { LANDSCAPE, center, clickAt, enterEditMode, openViewer } from '../helpers/viewer'
import { openTileEditor, roundPoints, seedMapJob, tileIds, tileRegions } from '../helpers/map'

/** Dispatch a real PointerEvent sequence with the requested pointerType ('pen' | 'touch' | 'mouse')
 *  on the element underneath the coordinates, honoring pointer capture. */
async function pointerStroke(
  page: Page,
  points: [number, number][],
  pointerType: 'pen' | 'touch' | 'mouse',
  opts?: { pointerId?: number; palmMidStroke?: [number, number] },
) {
  const pointerId = opts?.pointerId ?? (pointerType === 'pen' ? 201 : pointerType === 'touch' ? 301 : 1)
  await page.evaluate(({ pts, pType, pId, palm }) => {
    const start = pts[0]
    const target = document.elementFromPoint(start[0], start[1])
    if (!target) throw new Error(`No element at ${start[0]},${start[1]}`)
    const mk = (type: string, x: number, y: number, id = pId, pt = pType, buttons = type === 'pointerup' ? 0 : 1) =>
      new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        composed: true,
        clientX: x,
        clientY: y,
        button: type === 'pointermove' ? -1 : 0,
        buttons,
        pointerId: id,
        pointerType: pt,
        isPrimary: true,
      })
    target.dispatchEvent(mk('pointerdown', start[0], start[1]))
    for (let i = 1; i < pts.length; i++) {
      if (palm && i === 1) {
        const palmTarget = document.elementFromPoint(palm[0], palm[1]) ?? target
        palmTarget.dispatchEvent(mk('pointerdown', palm[0], palm[1], 999, 'touch', 1))
        palmTarget.dispatchEvent(mk('pointermove', palm[0] + 40, palm[1] + 40, 999, 'touch', 1))
        palmTarget.dispatchEvent(mk('pointerup', palm[0] + 40, palm[1] + 40, 999, 'touch', 0))
      }
      target.dispatchEvent(mk('pointermove', pts[i][0], pts[i][1]))
    }
    const end = pts[pts.length - 1]
    target.dispatchEvent(mk('pointerup', end[0], end[1]))
  }, { pts: points, pType: pointerType, pId: pointerId, palm: opts?.palmMidStroke })
}

/** One step of a pen stroke, so what is on screen halfway through can be looked at. */
async function penStep(page: Page, type: 'pointerdown' | 'pointermove' | 'pointerup', [x, y]: [number, number]) {
  await page.evaluate(({ type, x, y }) => {
    const held = window as unknown as { penTarget: Element }
    if (type === 'pointerdown') held.penTarget = document.elementFromPoint(x, y)!
    held.penTarget.dispatchEvent(new PointerEvent(type, {
      bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y, button: type === 'pointermove' ? -1 : 0,
      buttons: type === 'pointerup' ? 0 : 1, pointerId: 201, pointerType: 'pen', isPrimary: true,
    }))
  }, { type, x, y })
}

/** Where the scan lies once it has stopped moving: opening the editor re-frames it. */
async function restingBox(page: Page, testId: string) {
  const measure = async () => (await page.getByTestId(testId).boundingBox())!
  let box = await measure()
  await expect.poll(async () => {
    const before = box
    box = await measure()
    return box !== null && JSON.stringify(box) === JSON.stringify(before)
  }, { intervals: [250] }).toBe(true)
  return box
}

const linesOf = async (jobId: string, pageId: number) =>
  (await getPageDetail(jobId, pageId)).elements.flatMap((e) => e.lines)

test.describe('iPad Apple Pencil drawing and touch palm rejection', () => {
  test.use({ hasTouch: true })

  test('Page viewer: touch pans instead of drawing, pen draws with palm rejection, and on-screen controls work', async ({ page }) => {
    const jobId = await seedCompletedJob(uniqueName('iPad Page Editor'), 1, LANDSCAPE)
    const [pageId] = await jobPageIds(jobId)
    await openViewer(page, jobId, pageId)
    await enterEditMode(page)
    await expect(page.getByTestId('toggle-multi-select')).toBeVisible()
    await expect(page.getByTestId('toggle-snap-angle')).toBeVisible()

    const initialCount = (await getPageDetail(jobId, pageId)).elements.length
    await page.locator('[data-testid="pen-pill"][data-class="Paragraph"]').click()

    const box = await restingBox(page, 'overlay-box')
    const at = (nx: number, ny: number): [number, number] => [box.x + nx * box.width, box.y + ny * box.height]

    // 1. Finger/touch drag must pan (never draw a box).
    await pointerStroke(page, [at(0.04, 0.30), at(0.09, 0.55)], 'touch')
    await page.waitForTimeout(200)
    expect((await getPageDetail(jobId, pageId)).elements.length).toBe(initialCount)

    // Re-measure overlay box after touch pan.
    const box2 = await restingBox(page, 'overlay-box')
    const at2 = (nx: number, ny: number): [number, number] => [box2.x + nx * box2.width, box2.y + ny * box2.height]

    // 2. Apple Pencil ('pen') draws a Paragraph box, even if a palm touch lands mid-stroke.
    await pointerStroke(page, [at2(0.03, 0.30), at2(0.06, 0.42), at2(0.09, 0.55)], 'pen', {
      palmMidStroke: at2(0.75, 0.75),
    })
    await expect.poll(async () => (await getPageDetail(jobId, pageId)).elements.length).toBe(initialCount + 1)

    // 3. The pen only draws: the new box shows no handles to catch the next stroke, until
    // the select tool takes it. Free, which stands for Ctrl, comes with it.
    await expect(page.getByTestId('toggle-free-reshape')).toHaveCount(0)
    await expect(page.getByTestId('element-handle')).toHaveCount(0)
    await page.getByTestId('tool-select').click()
    await expect(page.getByTestId('toggle-free-reshape')).toBeVisible()
    await pointerStroke(page, [at2(0.06, 0.42)], 'pen')
    await expect(page.getByTestId('element-handle')).toHaveCount(8)
    await page.getByTestId('tool-erase').click()
    await expect(page.getByTestId('toggle-erase-checked')).toBeVisible()

    // 4. Polygon line drawn by pen taps + Finish shape button (no right-click or double-click).
    const linesBefore = (await getPageDetail(jobId, pageId)).elements.reduce((n, e) => n + e.lines.length, 0)
    await page.getByTestId('line-pen-polygon').click()
    for (const pt of [[0.15, 0.75], [0.35, 0.75], [0.35, 0.85], [0.15, 0.85]] as const) {
      const p = at2(pt[0], pt[1])
      await pointerStroke(page, [p], 'pen')
    }
    await expect(page.getByTestId('finish-poly-draft')).toBeVisible()
    await page.getByTestId('finish-poly-draft').click()
    await expect.poll(async () =>
      (await getPageDetail(jobId, pageId)).elements.reduce((n, e) => n + e.lines.length, 0),
    ).toBe(linesBefore + 1)

    // 5. Remove corner toggle removes a polygon corner on tap without right-click.
    await expect(page.getByTestId('toggle-remove-vertex')).toBeVisible()
    await page.getByTestId('toggle-remove-vertex').click()
    const firstCorner = (await page.getByTestId('line-vertex-handle').first().boundingBox())!
    await pointerStroke(page, [[firstCorner.x + firstCorner.width / 2, firstCorner.y + firstCorner.height / 2]], 'pen')
    await expect(page.getByTestId('line-vertex-handle')).toHaveCount(3)
  })

  test('Page viewer: the pen draws a rotated box in two strokes, seen before it is let go (#227)', async ({ page }) => {
    const jobId = await seedCompletedJob(uniqueName('iPad rotated box'), 1, LANDSCAPE)
    const [pageId] = await jobPageIds(jobId)
    await openViewer(page, jobId, pageId)
    await enterEditMode(page)
    const before = await linesOf(jobId, pageId)
    await page.getByTestId('line-pen-box').click()
    const box = await restingBox(page, 'overlay-box')
    const at = (nx: number, ny: number): [number, number] => [box.x + nx * box.width, box.y + ny * box.height]

    await penStep(page, 'pointerdown', at(0.02, 0.6))
    await penStep(page, 'pointermove', at(0.05, 0.6))
    await penStep(page, 'pointermove', at(0.09, 0.6))
    await expect(page.getByTestId('line-draft-side')).toHaveCount(1)
    await penStep(page, 'pointerup', at(0.09, 0.6))

    // The height starts on the side itself, where a pen naturally picks it up again.
    await penStep(page, 'pointerdown', at(0.09, 0.6))
    await penStep(page, 'pointermove', at(0.09, 0.66))
    await expect(page.getByTestId('line-draft')).toHaveCount(1)
    expect(await linesOf(jobId, pageId)).toHaveLength(before.length)
    await penStep(page, 'pointermove', at(0.09, 0.7))
    await penStep(page, 'pointerup', at(0.09, 0.7))

    await expect.poll(async () => (await linesOf(jobId, pageId)).length).toBe(before.length + 1)
    const known = new Set(before.map((l) => l.id))
    const drawn = (await linesOf(jobId, pageId)).find((l) => !known.has(l.id))!
    const wanted = [[0.02, 0.6], [0.09, 0.6], [0.09, 0.7], [0.02, 0.7]]
    drawn.polygon.forEach(([x, y], i) => {
      expect(x).toBeCloseTo(wanted[i][0], 2)
      expect(y).toBeCloseTo(wanted[i][1], 2)
    })
    await expect(page.getByTestId('line-draft')).toHaveCount(0)
  })

  test('Page viewer: a tap of the pen that gives a rotated box no height keeps its side, and Cancel shape drops it (#227)', async ({ page }) => {
    const jobId = await seedCompletedJob(uniqueName('iPad rotated box tap'), 1, LANDSCAPE)
    const [pageId] = await jobPageIds(jobId)
    await openViewer(page, jobId, pageId)
    await enterEditMode(page)
    const before = await linesOf(jobId, pageId)
    await page.getByTestId('line-pen-box').click()
    const box = await restingBox(page, 'overlay-box')
    const at = (nx: number, ny: number): [number, number] => [box.x + nx * box.width, box.y + ny * box.height]

    await pointerStroke(page, [at(0.02, 0.6), at(0.05, 0.6), at(0.09, 0.6)], 'pen')
    await expect(page.getByTestId('line-draft-side')).toHaveCount(1)
    await pointerStroke(page, [at(0.09, 0.6)], 'pen')
    await expect(page.getByTestId('line-draft-side')).toHaveCount(1)
    await page.getByTestId('cancel-draft').click()
    await expect(page.getByTestId('line-draft-side')).toHaveCount(0)
    await expect(page.getByTestId('cancel-draft')).toHaveCount(0)
    expect(await linesOf(jobId, pageId)).toHaveLength(before.length)
  })

  test('Page viewer: a pen stroke beside the shape just drawn draws a new one and leaves that one alone (#227)', async ({ page }) => {
    const unsavedCrops: string[] = []
    page.on('request', (r) => { if (/\/lines\/-\d+\/crop/.test(r.url())) unsavedCrops.push(r.url()) })
    const jobId = await seedCompletedJob(uniqueName('iPad pen beside'), 1, LANDSCAPE)
    const [pageId] = await jobPageIds(jobId)
    await openViewer(page, jobId, pageId)
    await enterEditMode(page)
    const before = await linesOf(jobId, pageId)
    await page.getByTestId('line-pen-polygon').click()
    const box = await restingBox(page, 'overlay-box')
    const at = (nx: number, ny: number): [number, number] => [box.x + nx * box.width, box.y + ny * box.height]

    await pointerStroke(page, [at(0.02, 0.6), at(0.06, 0.6), at(0.06, 0.7), at(0.02, 0.7), at(0.02, 0.6)], 'pen')
    await expect.poll(async () => (await linesOf(jobId, pageId)).length).toBe(before.length + 1)
    const known = new Set(before.map((l) => l.id))
    const first = (await linesOf(jobId, pageId)).find((l) => !known.has(l.id))!

    // Until it was saved it had no picture to ask for.
    await expect(page.getByTestId('loupe-crop')).toBeVisible()
    expect(unsavedCrops).toEqual([])

    // It is still selected: the next stroke sets off from its very corner.
    await penStep(page, 'pointerdown', at(0.06, 0.7))
    await penStep(page, 'pointermove', at(0.09, 0.7))
    await penStep(page, 'pointermove', at(0.09, 0.8))
    await expect(page.getByTestId('line-poly-draft')).toHaveCount(1)
    await penStep(page, 'pointermove', at(0.06, 0.8))
    await penStep(page, 'pointermove', at(0.06, 0.7))
    await penStep(page, 'pointerup', at(0.06, 0.7))
    await expect.poll(async () => (await linesOf(jobId, pageId)).length).toBe(before.length + 2)
    expect((await linesOf(jobId, pageId)).find((l) => l.id === first.id)!.polygon).toEqual(first.polygon)

    // Picked with the select tool, its handles are back.
    await page.getByTestId('tool-select').click()
    await pointerStroke(page, [at(0.04, 0.65)], 'pen')
    await expect(page.getByTestId('line-vertex-handle')).toHaveCount(first.polygon.length)
  })

  // Safari repaints in steps of 1/64 of an SVG unit, so a shape measuring less than that is
  // on the page and yet unseen. No picture taken here shows it: a screenshot paints afresh.
  test('Page viewer: a sliver of a shape is still drawn large enough for Safari to repaint (#227)', async ({ page }) => {
    const jobId = await seedCompletedJob(uniqueName('iPad sliver'), 1, LANDSCAPE)
    const [pageId] = await jobPageIds(jobId)
    await openViewer(page, jobId, pageId)
    await enterEditMode(page)
    const box = await restingBox(page, 'overlay-box')
    const at = (nx: number, ny: number): [number, number] => [box.x + nx * box.width, box.y + ny * box.height]
    const units = (testId: string) => page.getByTestId(testId).evaluate((el) => {
      const { width, height } = (el as SVGGraphicsElement).getBBox()
      return { width: Math.round(width), height: Math.round(height) }
    })

    await page.locator('[data-testid="pen-pill"][data-class="Paragraph"]').click()
    await penStep(page, 'pointerdown', at(0.02, 0.4))
    await penStep(page, 'pointermove', at(0.024, 0.8))
    await expect.poll(() => units('box-draft')).toEqual({ width: 40, height: 4000 })
    await penStep(page, 'pointerup', at(0.024, 0.8))

    await page.getByTestId('line-pen-polygon').click()
    await penStep(page, 'pointerdown', at(0.5, 0.94))
    await penStep(page, 'pointermove', at(0.54, 0.945))
    await expect.poll(() => units('line-poly-draft')).toEqual({ width: 400, height: 50 })
  })

  test('Tile editor: touch pans instead of drawing, pen draws and edits corners via touch controls', async ({ page }) => {
    const jobId = await seedMapJob(uniqueName('iPad Tile Editor'))
    const [tileId] = await tileIds(jobId)
    await openTileEditor(page, jobId, tileId)

    const box = await restingBox(page, 'tile-canvas')
    const at = (nx: number, ny: number): [number, number] => [box.x + nx * box.width, box.y + ny * box.height]

    // 1. Finger/touch tap & drag must NOT place draft points or draw regions.
    await pointerStroke(page, [at(0.25, 0.25)], 'touch')
    await pointerStroke(page, [at(0.30, 0.30), at(0.55, 0.55)], 'touch')
    await expect(page.getByTestId('draft-dot')).toHaveCount(0)
    expect((await tileRegions(jobId, tileId)).length).toBe(0)

    // Re-measure canvas after touch pan.
    const box2 = await restingBox(page, 'tile-canvas')
    const at2 = (nx: number, ny: number): [number, number] => [box2.x + nx * box2.width, box2.y + ny * box2.height]

    // 2. Pen taps place polygon vertices, and Finish shape button commits without right-click.
    for (const pt of [[0.2, 0.2], [0.6, 0.2], [0.6, 0.6]] as const) {
      await pointerStroke(page, [at2(pt[0], pt[1])], 'pen')
    }
    await expect(page.getByTestId('draft-dot')).toHaveCount(3)
    await expect(page.getByTestId('tile-finish-draft')).toBeVisible()
    await page.getByTestId('tile-finish-draft').click()
    await expect.poll(async () => (await tileRegions(jobId, tileId)).length).toBe(1)
    expect((await tileRegions(jobId, tileId))[0].points.length).toBe(3)

    // 3. Select tool exposes Multi, Add corner, and Remove corner controls for the selected shape.
    await page.getByTestId('tool-select').click()
    await expect(page.getByTestId('tile-toggle-multi')).toBeVisible()
    await expect(page.getByTestId('tile-add-vertex')).toBeVisible()
    await expect(page.getByTestId('tile-remove-vertex')).toBeVisible()

    // 4. Add corner mode inserts a corner on single pen tap anywhere on an edge (no double-click).
    await page.getByTestId('tile-add-vertex').click()
    await pointerStroke(page, [at2(0.4, 0.2)], 'pen')
    await expect.poll(async () => (await tileRegions(jobId, tileId))[0].points.length).toBe(4)
    await pointerStroke(page, [at2(0.6, 0.35)], 'pen')
    await expect.poll(async () => (await tileRegions(jobId, tileId))[0].points.length).toBe(5)

    // 5. Remove corner mode removes a corner on single pen tap (no right-click).
    await page.getByTestId('tile-remove-vertex').click()
    const vBox = (await page.getByTestId('vertex-handle').first().boundingBox())!
    await pointerStroke(page, [[vBox.x + vBox.width / 2, vBox.y + vBox.height / 2]], 'pen')
    await expect.poll(async () => (await tileRegions(jobId, tileId))[0].points.length).toBe(4)
  })

  test('Page viewer: Merge joins the lines picked with Multi, and Cut cuts the selected one, without a key (#228)', async ({ page }) => {
    const jobId = await seedCompletedJob(uniqueName('iPad merge and cut'), 1, LANDSCAPE)
    const [pageId] = await jobPageIds(jobId)
    await openViewer(page, jobId, pageId)
    await enterEditMode(page)
    const paragraph = async () =>
      (await getPageDetail(jobId, pageId)).elements.find((e) => e.class_name === 'Paragraph')!.lines
    const [first, second, third] = await paragraph()
    const box = await restingBox(page, 'overlay-box')
    const at = ([nx, ny]: [number, number]): [number, number] => [box.x + nx * box.width, box.y + ny * box.height]
    const near = (ring: [number, number][]) => ring.map(([x, y]) => [expect.closeTo(x, 2), expect.closeTo(y, 2)])
    const merge = page.getByTestId('merge-selection')
    const cut = page.getByTestId('toggle-cut')

    await expect(merge).toBeDisabled()
    await expect(cut).toBeDisabled()
    await pointerStroke(page, [at(center(first.polygon))], 'pen')
    await expect(cut).toBeEnabled()
    await expect(merge).toBeDisabled()

    await page.getByTestId('toggle-multi-select').click()
    await pointerStroke(page, [at(center(second.polygon))], 'pen')
    await expect(cut).toBeDisabled()
    await merge.click()
    await expect.poll(async () => (await paragraph()).map((l) => l.id)).toEqual([first.id, third.id])
    const [tl, tr] = first.polygon
    const [, , br, bl] = second.polygon
    const merged = (await paragraph())[0].polygon
    expect(merged).toHaveLength(4)
    expect(merged).toEqual(expect.arrayContaining(near([tl, tr, br, bl])))
    await expect(merge).toBeDisabled()
    await expect(page.getByTestId('toggle-multi-select')).toHaveAttribute('aria-pressed', 'false')

    // A second tap on Cut puts the scissors away again.
    await pointerStroke(page, [at(center(third.polygon))], 'pen')
    await cut.click()
    await expect(cut).toHaveAttribute('aria-pressed', 'true')
    await cut.click()
    await expect(cut).toHaveAttribute('aria-pressed', 'false')

    await cut.click()
    const [x, y] = center(third.polygon)
    await pointerStroke(page, [at([x, y - 0.08]), at([x, y]), at([x, y + 0.08])], 'pen')
    await expect.poll(async () => (await paragraph()).length).toBe(3)
    const [a, b, c, d] = third.polygon
    expect((await paragraph()).find((l) => l.id === third.id)!.polygon).toEqual(near([a, [x, b[1]], [x, c[1]], d]))
    await expect(cut).toHaveAttribute('aria-pressed', 'false')
  })

  test('Tile editor: Merge joins the polygons picked with Multi, and polygons offer no Cut (#228)', async ({ page }) => {
    const jobId = await seedMapJob(uniqueName('iPad tile merge'))
    const [tileId] = await tileIds(jobId)
    await openTileEditor(page, jobId, tileId)
    const box = await restingBox(page, 'tile-canvas')
    const at = ([nx, ny]: readonly [number, number]): [number, number] => [box.x + nx * box.width, box.y + ny * box.height]
    const shapes = [
      [[0.2, 0.2], [0.6, 0.2], [0.6, 0.6], [0.2, 0.6]],
      [[0.5, 0.5], [0.8, 0.5], [0.8, 0.8], [0.5, 0.8]],
    ] as [number, number][][]
    for (const [i, shape] of shapes.entries()) {
      for (const pt of shape) await pointerStroke(page, [at(pt)], 'pen')
      await page.getByTestId('tile-finish-draft').click()
      await expect.poll(async () => (await tileRegions(jobId, tileId)).length).toBe(i + 1)
    }
    const [first] = await tileRegions(jobId, tileId)

    await page.getByTestId('tool-select').click()
    const merge = page.getByTestId('tile-merge')
    await expect(merge).toBeDisabled()
    await expect(page.getByTestId('tile-cut')).toHaveCount(0)
    await pointerStroke(page, [at([0.35, 0.35])], 'pen')
    await page.getByTestId('tile-toggle-multi').click()
    await pointerStroke(page, [at([0.7, 0.7])], 'pen')
    await merge.click()

    await expect.poll(async () => (await tileRegions(jobId, tileId)).map((r) => r.id)).toEqual([first.id])
    const sorted = (ring: [number, number][]) => [...ring].sort((p, q) => p[0] - q[0] || p[1] - q[1])
    expect(sorted(roundPoints((await tileRegions(jobId, tileId))[0].points))).toEqual(sorted([
      [0.2, 0.2], [0.6, 0.2], [0.6, 0.5], [0.8, 0.5], [0.8, 0.8], [0.5, 0.8], [0.5, 0.6], [0.2, 0.6],
    ]))
    await expect(page.getByTestId('tile-toggle-multi')).toHaveAttribute('aria-pressed', 'false')
  })

  test('Tile editor: Cut cuts the selected traced line where the pen taps (#228)', async ({ page }) => {
    const jobId = await seedMapJob(uniqueName('iPad tile cut'), 1, 'map_lines')
    const [tileId] = await tileIds(jobId)
    await openTileEditor(page, jobId, tileId)
    const box = await restingBox(page, 'tile-canvas')
    const at = (nx: number, ny: number): [number, number] => [box.x + nx * box.width, box.y + ny * box.height]
    for (const x of [0.2, 0.8]) await pointerStroke(page, [at(x, 0.3)], 'pen')
    await page.getByTestId('tile-finish-draft').click()
    await expect.poll(async () => (await tileRegions(jobId, tileId)).length).toBe(1)

    await page.getByTestId('tool-select').click()
    await page.getByTestId('tile-cut').click()
    await pointerStroke(page, [at(0.5, 0.3)], 'pen')
    await expect.poll(async () => (await tileRegions(jobId, tileId)).map((r) => roundPoints(r.points)))
      .toEqual([[[0.2, 0.3], [0.5, 0.3]], [[0.5, 0.3], [0.8, 0.3]]])
    await expect(page.getByTestId('tile-cut')).toHaveAttribute('aria-pressed', 'false')
  })
})

test.describe('Without a touch screen', () => {
  test.skip(({ hasTouch }) => hasTouch, 'a mouse alone')

  test('the page editor offers no stand-ins for keys, and Finish shape still ends an outline', async ({ page }) => {
    const jobId = await seedCompletedJob(uniqueName('Desktop Page Editor'), 1, LANDSCAPE)
    const [pageId] = await jobPageIds(jobId)
    await openViewer(page, jobId, pageId)
    await enterEditMode(page)
    const lineCount = async () => (await getPageDetail(jobId, pageId)).elements.reduce((n, e) => n + e.lines.length, 0)

    await expect(page.getByTestId('tool-select')).toBeVisible()
    for (const toggle of ['toggle-multi-select', 'toggle-free-reshape', 'toggle-snap-angle', 'merge-selection', 'toggle-cut']) {
      await expect(page.getByTestId(toggle)).toHaveCount(0)
    }
    await page.getByTestId('tool-erase').click()
    await expect(page.getByTestId('tool-erase')).toHaveAttribute('aria-pressed', 'true')
    await expect(page.getByTestId('toggle-erase-checked')).toHaveCount(0)

    await page.getByTestId('tool-select').click()
    const [line] = (await getPageDetail(jobId, pageId)).elements[1].lines
    await clickAt(page, center(line.polygon))
    await expect(page.getByTestId('line-vertex-handle')).toHaveCount(4)
    await expect(page.getByTestId('toggle-remove-vertex')).toHaveCount(0)

    const before = await lineCount()
    await page.getByTestId('line-pen-polygon').click()
    for (const pt of [[0.15, 0.75], [0.35, 0.75], [0.35, 0.85], [0.15, 0.85]] as const) await clickAt(page, pt)
    await page.getByTestId('finish-poly-draft').click()
    await expect.poll(lineCount).toBe(before + 1)
  })

  test('the tile editor offers no stand-ins for keys, and Finish shape still ends a shape', async ({ page }) => {
    const jobId = await seedMapJob(uniqueName('Desktop Tile Editor'))
    const [tileId] = await tileIds(jobId)
    await openTileEditor(page, jobId, tileId)
    const box = await restingBox(page, 'tile-canvas')

    for (const [x, y] of [[0.2, 0.2], [0.6, 0.2], [0.6, 0.6]]) await page.mouse.click(box.x + x * box.width, box.y + y * box.height)
    await expect(page.getByTestId('draft-dot')).toHaveCount(3)
    await page.getByTestId('tile-finish-draft').click()
    await expect.poll(async () => (await tileRegions(jobId, tileId)).map((r) => r.points.length)).toEqual([3])

    await page.getByTestId('tool-select').click()
    await expect(page.getByTestId('vertex-handle')).toHaveCount(3)
    for (const control of ['tile-toggle-multi', 'tile-add-vertex', 'tile-remove-vertex', 'tile-merge']) {
      await expect(page.getByTestId(control)).toHaveCount(0)
    }
  })
})
