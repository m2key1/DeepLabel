import { test, expect } from '../helpers/test'
import { getPageDetail, jobPageIds, seedCompletedJob, uniqueName } from '../helpers/api'
import { LANDSCAPE, center, clickAt, enterEditMode, openViewer } from '../helpers/viewer'
import { openTileEditor, seedMapJob, tileIds, tileRegions } from '../helpers/map'

/** Dispatch a real PointerEvent sequence with the requested pointerType ('pen' | 'touch' | 'mouse')
 *  on the element underneath the coordinates, honoring pointer capture. */
async function pointerStroke(
  page: import('@playwright/test').Page,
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

    const box = (await page.getByTestId('overlay-box').boundingBox())!
    const at = (nx: number, ny: number): [number, number] => [box.x + nx * box.width, box.y + ny * box.height]

    // 1. Finger/touch drag must pan (never draw a box).
    await pointerStroke(page, [at(0.04, 0.30), at(0.09, 0.55)], 'touch')
    await page.waitForTimeout(200)
    expect((await getPageDetail(jobId, pageId)).elements.length).toBe(initialCount)

    // Re-measure overlay box after touch pan.
    const box2 = (await page.getByTestId('overlay-box').boundingBox())!
    const at2 = (nx: number, ny: number): [number, number] => [box2.x + nx * box2.width, box2.y + ny * box2.height]

    // 2. Apple Pencil ('pen') draws a Paragraph box, even if a palm touch lands mid-stroke.
    await pointerStroke(page, [at2(0.03, 0.30), at2(0.06, 0.42), at2(0.09, 0.55)], 'pen', {
      palmMidStroke: at2(0.75, 0.75),
    })
    await expect.poll(async () => (await getPageDetail(jobId, pageId)).elements.length).toBe(initialCount + 1)

    // 3. On-screen Free toggle replaces Ctrl and hides handles so pen can draw over a selection.
    await expect(page.getByTestId('element-handle')).toHaveCount(8)
    await page.getByTestId('toggle-free-reshape').click()
    await expect(page.getByTestId('element-handle')).toHaveCount(0)
    await page.getByTestId('toggle-free-reshape').click()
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

  test('Tile editor: touch pans instead of drawing, pen draws and edits corners via touch controls', async ({ page }) => {
    const jobId = await seedMapJob(uniqueName('iPad Tile Editor'))
    const [tileId] = await tileIds(jobId)
    await openTileEditor(page, jobId, tileId)

    const box = (await page.getByTestId('tile-canvas').boundingBox())!
    const at = (nx: number, ny: number): [number, number] => [box.x + nx * box.width, box.y + ny * box.height]

    // 1. Finger/touch tap & drag must NOT place draft points or draw regions.
    await pointerStroke(page, [at(0.25, 0.25)], 'touch')
    await pointerStroke(page, [at(0.30, 0.30), at(0.55, 0.55)], 'touch')
    await expect(page.getByTestId('draft-dot')).toHaveCount(0)
    expect((await tileRegions(jobId, tileId)).length).toBe(0)

    // Re-measure canvas after touch pan.
    const box2 = (await page.getByTestId('tile-canvas').boundingBox())!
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
})

test.describe('Without a touch screen', () => {
  test('the page editor offers no stand-ins for keys, and Finish shape still ends an outline', async ({ page }) => {
    const jobId = await seedCompletedJob(uniqueName('Desktop Page Editor'), 1, LANDSCAPE)
    const [pageId] = await jobPageIds(jobId)
    await openViewer(page, jobId, pageId)
    await enterEditMode(page)
    const lineCount = async () => (await getPageDetail(jobId, pageId)).elements.reduce((n, e) => n + e.lines.length, 0)

    await expect(page.getByTestId('tool-select')).toBeVisible()
    for (const toggle of ['toggle-multi-select', 'toggle-free-reshape', 'toggle-snap-angle']) {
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
    const box = (await page.getByTestId('tile-canvas').boundingBox())!

    for (const [x, y] of [[0.2, 0.2], [0.6, 0.2], [0.6, 0.6]]) await page.mouse.click(box.x + x * box.width, box.y + y * box.height)
    await expect(page.getByTestId('draft-dot')).toHaveCount(3)
    await page.getByTestId('tile-finish-draft').click()
    await expect.poll(async () => (await tileRegions(jobId, tileId)).map((r) => r.points.length)).toEqual([3])

    await page.getByTestId('tool-select').click()
    await expect(page.getByTestId('vertex-handle')).toHaveCount(3)
    for (const control of ['tile-toggle-multi', 'tile-add-vertex', 'tile-remove-vertex']) {
      await expect(page.getByTestId(control)).toHaveCount(0)
    }
  })
})
