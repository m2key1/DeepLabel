import { test, expect } from '../helpers/test'
import type { Page } from '@playwright/test'
import { getPageDetail, jobPageIds, pageLines, seedCompletedJob, uniqueName } from '../helpers/api'
import { LANDSCAPE, center, clickAt, enterEditMode, openViewer, toPixels, type NormPoint } from '../helpers/viewer'
import { clickTile, jobClasses, openTileEditor, seedMapJob, seedRegion, tileIds, tileRegions } from '../helpers/map'

const setDimming = (page: Page, on: boolean) => page.request.patch('/api/settings', { data: { dim_nearby: on } })

async function openEditor(page: Page) {
  const jobId = await seedCompletedJob(uniqueName('Focus'), 1, LANDSCAPE)
  const [pageId] = await jobPageIds(jobId)
  await openViewer(page, jobId, pageId)
  await enterEditMode(page)
  const lines = [...await pageLines(jobId, pageId)]
    .sort((a, b) => center(a.polygon as NormPoint[])[1] - center(b.polygon as NormPoint[])[1])
  return { jobId, pageId, lines }
}

test.describe('Scenario: showing only the shape in hand (#257)', () => {
  test('a tap hides everything else until the next tap, and what is hidden cannot be picked', async ({ page }) => {
    const { jobId, pageId, lines } = await openEditor(page)
    const before = await getPageDetail(jobId, pageId)
    const boxes = page.getByTestId('region-box')
    const others = page.getByTestId('line-poly')
    const handles = page.getByTestId('line-vertex-handle')
    const note = page.getByTestId('focus-note')
    const shapes = before.elements.filter((e: { kind: string }) => e.kind !== 'orphan').length
    await expect(boxes).toHaveCount(shapes)

    await clickAt(page, center(lines[1].polygon as NormPoint[]))
    await expect(handles).toHaveCount(4)
    // The selected line is drawn with its handles, apart from the others.
    await expect(others).toHaveCount(lines.length - 1)

    await page.keyboard.press('f')
    await expect(note).toBeVisible()
    await expect(handles).toHaveCount(4)
    await expect(others).toHaveCount(0)
    await expect(boxes).toHaveCount(0)

    // A hidden line under the pointer is not there to be picked: the click lands on nothing.
    await clickAt(page, center(lines[3].polygon as NormPoint[]))
    await expect(handles).toHaveCount(0)
    await expect(others).toHaveCount(0)
    await expect(note).toBeVisible()

    await page.keyboard.press('f')
    await expect(note).toHaveCount(0)
    await expect(boxes).toHaveCount(shapes)
    await expect(others).toHaveCount(lines.length)

    await page.keyboard.press('f')
    await expect(others).toHaveCount(0)
    await note.click()
    await expect(others).toHaveCount(lines.length)
    expect((await getPageDetail(jobId, pageId)).elements).toEqual(before.elements)
  })

  test('holding the key shows it only until the key is let go', async ({ page }) => {
    const { lines } = await openEditor(page)
    const others = page.getByTestId('line-poly')
    await expect(others).toHaveCount(lines.length)
    await page.keyboard.down('f')
    await expect(others).toHaveCount(0)
    await page.waitForTimeout(500)
    await page.keyboard.up('f')
    await expect(others).toHaveCount(lines.length)
    await expect(page.getByTestId('focus-note')).toHaveCount(0)
  })

  test('on a map tile only the selected shape stays, and a new one is drawn on the bare scan', async ({ page }) => {
    const jobId = await seedMapJob(uniqueName('Tile focus'))
    const [tileId] = await tileIds(jobId)
    const cls = (await jobClasses(jobId)).find((c) => c.id !== 0)!
    const first = await seedRegion(tileId, cls.id, [[0.1, 0.1], [0.4, 0.1], [0.4, 0.4], [0.1, 0.4]])
    await seedRegion(tileId, cls.id, [[0.6, 0.6], [0.9, 0.6], [0.9, 0.9], [0.6, 0.9]])
    await openTileEditor(page, jobId, tileId)
    const shapes = page.getByTestId('map-region')
    await expect(shapes).toHaveCount(2)

    await page.getByTestId('tool-select').click()
    await clickTile(page, [0.25, 0.25])
    await expect(shapes.and(page.locator('[data-selected="true"]'))).toHaveCount(1)
    await page.keyboard.press('f')
    await expect(shapes).toHaveCount(1)
    await expect(shapes).toHaveAttribute('data-region-id', String(first.id))

    await page.getByTestId('tool-draw').click()
    await clickTile(page, [0.45, 0.45])
    await expect(page.getByTestId('draft-dot')).toHaveCount(1)
    await expect(shapes).toHaveCount(0)
    await page.keyboard.press('Escape')
    await page.keyboard.press('f')
    await expect(shapes).toHaveCount(2)
    expect(await tileRegions(jobId, tileId)).toHaveLength(2)
  })
})

test.describe('Scenario: nearby shapes step back while drawing (#258)', () => {
  test.afterEach(({ page }) => setDimming(page, true))

  const dimmed = (page: Page) => page.locator('[data-testid="line-poly"][data-dimmed]')

  async function drawBeside(page: Page, [x, y]: NormPoint) {
    const from = await toPixels(page, [x, y - 0.01])
    const to = await toPixels(page, [x + 0.04, y + 0.01])
    await page.mouse.move(from.x, from.y)
    await page.mouse.down()
    await page.mouse.move(to.x, to.y, { steps: 5 })
  }

  test('only the shapes close to the new box fade, and they come back when it is done', async ({ page }) => {
    const { lines } = await openEditor(page)
    await page.locator('[data-testid="pen-pill"][data-class="Paragraph"]').click()
    const near = lines[0]
    const far = lines[lines.length - 1]
    const line = (id: number) => page.locator(`[data-testid="line-poly"][data-id="${id}"]`)
    await expect(dimmed(page)).toHaveCount(0)

    await drawBeside(page, center(near.polygon as NormPoint[]))
    await expect(page.getByTestId('box-draft')).toBeVisible()
    await expect(line(near.id)).toHaveAttribute('data-dimmed', 'true')
    await expect(line(near.id)).toHaveAttribute('stroke-opacity', '0.35')
    await expect(line(far.id)).toHaveAttribute('stroke-opacity', '1')
    await expect(line(far.id)).not.toHaveAttribute('data-dimmed', 'true')

    await page.keyboard.press('Escape')
    await page.mouse.up()
    await expect(dimmed(page)).toHaveCount(0)
    await expect(line(near.id)).toHaveAttribute('stroke-opacity', '1')
  })

  test('the setting switches it off', async ({ page }) => {
    await page.goto('/settings?section=visibility')
    const choice = page.getByRole('checkbox', { name: /Dim nearby shapes/ })
    await expect(choice).toBeChecked()
    await choice.click()
    await expect.poll(async () => (await (await page.request.get('/api/settings')).json()).dim_nearby).toBe(false)

    const { lines } = await openEditor(page)
    await page.locator('[data-testid="pen-pill"][data-class="Paragraph"]').click()
    await drawBeside(page, center(lines[0].polygon as NormPoint[]))
    await expect(page.getByTestId('box-draft')).toBeVisible()
    await expect(dimmed(page)).toHaveCount(0)
    await page.keyboard.press('Escape')
    await page.mouse.up()
  })

  test('on a map tile the neighbour of a dragged corner fades', async ({ page }) => {
    const jobId = await seedMapJob(uniqueName('Tile dimming'))
    const [tileId] = await tileIds(jobId)
    const cls = (await jobClasses(jobId)).find((c) => c.id !== 0)!
    await seedRegion(tileId, cls.id, [[0.1, 0.1], [0.4, 0.1], [0.4, 0.4], [0.1, 0.4]])
    const beside = await seedRegion(tileId, cls.id, [[0.41, 0.1], [0.6, 0.1], [0.6, 0.4], [0.41, 0.4]])
    await seedRegion(tileId, cls.id, [[0.8, 0.8], [0.95, 0.8], [0.95, 0.95], [0.8, 0.95]])
    await openTileEditor(page, jobId, tileId)
    await page.getByTestId('tool-select').click()
    await clickTile(page, [0.25, 0.25])
    const faded = page.locator('[data-testid="map-region"][data-dimmed]')
    await expect(faded).toHaveCount(0)

    const box = (await page.getByTestId('tile-canvas').boundingBox())!
    await page.mouse.move(box.x + 0.4 * box.width, box.y + 0.4 * box.height)
    await page.mouse.down()
    await page.mouse.move(box.x + 0.38 * box.width, box.y + 0.43 * box.height, { steps: 4 })
    await expect(faded).toHaveCount(1)
    await expect(faded).toHaveAttribute('data-region-id', String(beside.id))
    await page.keyboard.press('Escape')
    await page.mouse.up()
    await expect(faded).toHaveCount(0)
  })
})
