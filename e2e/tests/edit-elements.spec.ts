import { test, expect } from '../helpers/test'
import {
  drawLine, getPageDetail, jobPageIds, pageLines, seedCompletedJob, seedJobWithoutLayout, seedJobWithoutPipeline, uniqueName,
} from '../helpers/api'
import { LANDSCAPE, center, clickAt, dragAt, dragPixels, enterEditMode, openViewer, scanZoom, toPixels } from '../helpers/viewer'

interface Element {
  id: number
  class_name: string
  kind: string
  bbox: number[]
  lines: { id: number }[]
}

async function seedEditor(page: import('@playwright/test').Page) {
  const jobId = await seedCompletedJob(uniqueName('Element editing'), 1, LANDSCAPE)
  const [pageId] = await jobPageIds(jobId)
  await openViewer(page, jobId, pageId)
  await enterEditMode(page)
  return { jobId, pageId }
}

const elements = async (jobId: string, pageId: number): Promise<Element[]> =>
  (await getPageDetail(jobId, pageId)).elements

const paragraph = (els: Element[]) => els.find((e) => e.class_name === 'Paragraph')!

// A point inside the Paragraph box but in the gap between its line polygons,
// so a click selects the element itself rather than a line.
const PARAGRAPH_GAP: [number, number] = [0.5, 0.42]

test.describe('Scenario: correcting the layout', () => {
  test('drawing a new element with the pen, then undoing it', async ({ page }) => {
    const { jobId, pageId } = await seedEditor(page)

    await page.locator('[data-testid="pen-pill"][data-class="Paragraph"]').click()
    await dragAt(page, [0.03, 0.3], [0.08, 0.55])
    await expect.poll(async () => (await elements(jobId, pageId)).length).toBe(3)
    const drawn = (await elements(jobId, pageId)).find((e) => e.bbox[2] < 0.1)!
    expect(drawn.class_name).toBe('Paragraph')
    const target = [0.03, 0.3, 0.08, 0.55]
    drawn.bbox.forEach((v, i) => expect(Math.abs(v - target[i])).toBeLessThan(0.02))

    await page.keyboard.press('ControlOrMeta+z')
    await expect.poll(async () => (await elements(jobId, pageId)).length).toBe(2)
  })

  test('holding Ctrl hides the selected box\'s handles and draws over its corner instead of resizing it', async ({ page }) => {
    const { jobId, pageId } = await seedEditor(page)
    const handles = page.getByTestId('element-handle')

    await page.locator('[data-testid="pen-pill"][data-class="Paragraph"]').click()
    await dragAt(page, [0.03, 0.3], [0.08, 0.55])
    await expect.poll(async () => (await elements(jobId, pageId)).length).toBe(3)
    const first = (await elements(jobId, pageId)).find((e) => e.bbox[2] < 0.1)!
    await expect(handles).toHaveCount(8)

    await page.keyboard.down('Control')
    await expect(handles).toHaveCount(0)
    await dragAt(page, [first.bbox[2], first.bbox[3]], [0.14, 0.7])
    await page.keyboard.up('Control')

    await expect.poll(async () => (await elements(jobId, pageId)).length).toBe(4)
    const els = await elements(jobId, pageId)
    expect(els.find((e) => e.id === first.id)!.bbox).toEqual(first.bbox)
    const second = els.find((e) => e.bbox[2] > 0.12 && e.bbox[2] < 0.16)!
    expect(second.class_name).toBe('Paragraph')
    ;[first.bbox[2], first.bbox[3], 0.14, 0.7].forEach((v, i) => expect(Math.abs(second.bbox[i] - v)).toBeLessThan(0.02))
    await expect(handles).toHaveCount(8)
  })

  test('the pen draws columns inside a table, one after another, without picking the table', async ({ page }) => {
    const { jobId, pageId } = await seedEditor(page)
    const pen = (name: string) => page.locator(`[data-testid="pen-pill"][data-class="${name}"]`)
    const near = (bbox: number[]) => bbox.map((v) => expect.closeTo(v, 1))
    const ofClass = async (name: string) =>
      (await elements(jobId, pageId)).filter((e) => e.class_name === name).map((e) => e.bbox)
        .sort((a, b) => a[0] - b[0])
    const TABLE = [0.12, 0.87, 0.88, 0.99]
    const COLUMNS = [[0.15, 0.89, 0.45, 0.97], [0.55, 0.89, 0.85, 0.97]]

    await pen('Table').click()
    await dragAt(page, [TABLE[0], TABLE[1]], [TABLE[2], TABLE[3]])
    await expect.poll(() => ofClass('Table')).toEqual([near(TABLE)])
    await expect(page.getByTestId('selected-class')).toHaveValue('Table')

    // Loading the Column pen leaves the selected table a Table. The first stroke lands
    // inside the table while it is selected, the second while the first column is.
    await pen('Column').click()
    for (const [i, c] of COLUMNS.entries()) {
      await dragAt(page, [c[0], c[1]], [c[2], c[3]])
      await expect.poll(() => ofClass('Column')).toEqual(COLUMNS.slice(0, i + 1).map(near))
      await expect(page.getByTestId('selected-class')).toHaveValue('Column')
    }
    await expect(pen('Column')).toHaveAttribute('aria-pressed', 'true')
    // Never picked up, so never moved or reclassed by the strokes aimed inside it.
    expect(await ofClass('Table')).toEqual([near(TABLE)])
    expect((await elements(jobId, pageId)).length).toBe(5)
  })

  test('the editor opens in the select tool, so a click picks what it lands on', async ({ page }) => {
    const { jobId, pageId } = await seedEditor(page)
    await expect(page.getByTestId('tool-select')).toHaveAttribute('aria-pressed', 'true')

    await clickAt(page, PARAGRAPH_GAP)
    await expect(page.getByTestId('element-handle')).toHaveCount(8)
    await expect(page.getByTestId('selected-class')).toHaveValue('Paragraph')
    await expect(page.getByTestId('box-draft-corner')).toHaveCount(0)
    expect((await elements(jobId, pageId)).length).toBe(2)
  })

  test('a pen click on top of a box starts a box there and leaves the selected one alone', async ({ page }) => {
    const { jobId, pageId } = await seedEditor(page)
    const pen = (name: string) => page.locator(`[data-testid="pen-pill"][data-class="${name}"]`)
    const near = (bbox: number[]) => bbox.map((v) => expect.closeTo(v, 1))
    await page.getByTestId('tool-select').click()
    await clickAt(page, PARAGRAPH_GAP)
    await expect(page.getByTestId('selected-class')).toHaveValue('Paragraph')

    // The rail loads the pen for the next box; the selected one keeps its class.
    await pen('Header').click()
    await expect(pen('Header')).toHaveAttribute('aria-pressed', 'true')
    await expect(page.getByTestId('selected-class')).toHaveValue('Paragraph')

    // Two clicks, both on top of the paragraph and its lines, lay the box down.
    await clickAt(page, [0.3, 0.4])
    await expect(page.getByTestId('box-draft-corner')).toBeVisible()
    await clickAt(page, [0.6, 0.6])
    await expect
      .poll(async () => (await elements(jobId, pageId))
        .map((e) => ({ class_name: e.class_name, bbox: e.bbox }))
        .sort((a, b) => a.class_name.localeCompare(b.class_name) || a.bbox[1] - b.bbox[1]))
      .toEqual([
        { class_name: 'Header', bbox: near([0.1, 0.05, 0.9, 0.15]) },
        { class_name: 'Header', bbox: near([0.3, 0.4, 0.6, 0.6]) },
        { class_name: 'Paragraph', bbox: near([0.1, 0.2, 0.9, 0.85]) },
      ])
  })

  test('a click selects the innermost item and + steps out to its element', async ({ page }) => {
    const { jobId, pageId } = await seedEditor(page)

    // The center of the Paragraph lands on one of its lines first.
    await clickAt(page, [0.5, 0.5])
    await expect(page.getByTestId('line-vertex-handle')).toHaveCount(4)

    await page.keyboard.press('+')
    await expect(page.getByTestId('element-handle')).toHaveCount(8)

    // Resize via the south-east handle.
    const before = paragraph(await elements(jobId, pageId)).bbox
    await dragAt(page, [before[2], before[3]], [0.95, 0.9])
    await expect
      .poll(async () => paragraph(await elements(jobId, pageId)).bbox.slice(2))
      .toEqual([expect.closeTo(0.95, 1), expect.closeTo(0.9, 1)])
  })

  test('clicking the same spot again steps through what else is under it', async ({ page }) => {
    await seedEditor(page)

    // A line first, as above - and the moment it is selected its handles cover it, so
    // the next click lands on one of them rather than on the line's body.
    await clickAt(page, [0.5, 0.5])
    await expect(page.getByTestId('line-vertex-handle')).toHaveCount(4)

    // A handle pressed and released without moving is a click on what is underneath,
    // not a reshape that happened to change nothing.
    await page.getByTestId('line-edge-handle').first().click()
    await expect(page.getByTestId('element-handle')).toHaveCount(8)
    await expect(page.getByTestId('line-vertex-handle')).toHaveCount(0)

    // And round again, so nothing under the cursor is out of reach.
    await clickAt(page, [0.5, 0.5])
    await expect(page.getByTestId('line-vertex-handle')).toHaveCount(4)
  })

  test('Escape lets go of the selection before it leaves edit mode', async ({ page }) => {
    await seedEditor(page)
    await clickAt(page, [0.5, 0.5])
    await expect(page.getByTestId('line-vertex-handle')).toHaveCount(4)

    await page.keyboard.press('Escape')

    // The selection goes; the editor stays.
    await expect(page.getByTestId('line-vertex-handle')).toHaveCount(0)
    await expect(page.getByTestId('region-list')).toBeVisible()

    // A second Escape is what leaves, as it always did.
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('region-list')).toHaveCount(0)
  })

  test('moving an element by drag and nudging with shift+arrow', async ({ page }) => {
    const { jobId, pageId } = await seedEditor(page)

    // Moving is the select tool's: with the pen loaded the same drag draws a new box.
    await page.getByTestId('tool-select').click()
    await clickAt(page, PARAGRAPH_GAP)
    await expect(page.getByTestId('element-handle')).toHaveCount(8)

    await dragAt(page, PARAGRAPH_GAP, [PARAGRAPH_GAP[0] + 0.03, PARAGRAPH_GAP[1] + 0.05])
    await expect
      .poll(async () => paragraph(await elements(jobId, pageId)).bbox[0])
      .toBeGreaterThan(0.11)
    expect((await elements(jobId, pageId)).length).toBe(2)

    const before = paragraph(await elements(jobId, pageId)).bbox
    await page.keyboard.press('Shift+ArrowRight')
    await expect
      .poll(async () => paragraph(await elements(jobId, pageId)).bbox[0])
      .toBeCloseTo(before[0] + 0.002, 5)
  })

  test('a digit hotkey loads its pen and leaves the selected element alone', async ({ page }) => {
    const { jobId, pageId } = await seedEditor(page)

    await clickAt(page, PARAGRAPH_GAP)
    await expect(page.getByTestId('element-handle')).toHaveCount(8)

    // Display order puts BigParagraph on digit 3.
    await page.keyboard.press('3')
    await expect(page.locator('[data-testid="pen-pill"][data-class="BigParagraph"]'))
      .toHaveAttribute('aria-pressed', 'true')
    await expect(page.getByTestId('selected-class')).toHaveValue('Paragraph')
    await dragAt(page, [0.03, 0.3], [0.08, 0.55])
    await expect
      .poll(async () => (await elements(jobId, pageId)).map((e) => e.class_name).sort())
      .toEqual(['BigParagraph', 'Header', 'Paragraph'])
  })
})

test.describe('Scenario: working on several boxes at once', () => {
  const merged = (page: import('@playwright/test').Page) =>
    page.locator('[data-testid="region-box"][data-merged]')

  // A rectangle that wholly contains the given boxes, with room to spare.
  const around = (boxes: number[][]): [[number, number], [number, number]] => {
    const pad = 0.01
    return [
      [Math.min(...boxes.map((b) => b[0])) - pad, Math.min(...boxes.map((b) => b[1])) - pad],
      [Math.max(...boxes.map((b) => b[2])) + pad, Math.max(...boxes.map((b) => b[3])) + pad],
    ]
  }

  test('shift-dragging a box over the page gathers what it wholly covers', async ({ page }) => {
    const { jobId, pageId } = await seedEditor(page)
    const els = await elements(jobId, pageId)
    expect(els.length).toBe(2)

    const [from, to] = around(els.map((e) => e.bbox))
    await dragAt(page, from, to, { shift: true })

    await expect(merged(page)).toHaveCount(els.length)
    await expect(page.getByText(`${els.length} boxes selected`, { exact: false })).toBeVisible()

    // Paired presence/absence: a sweep that covers only one leaves the other out.
    const [oneFrom, oneTo] = around([paragraph(els).bbox])
    await page.keyboard.press('Escape')
    await expect(merged(page)).toHaveCount(0)
    await dragAt(page, oneFrom, oneTo, { shift: true })
    await expect(merged(page)).toHaveCount(1)
    await expect(merged(page)).toHaveAttribute('data-id', String(paragraph(els).id))
  })

  test('a hidden class is not swept up', async ({ page }) => {
    const { jobId, pageId } = await seedEditor(page)
    const els = await elements(jobId, pageId)
    const para = paragraph(els)

    await page.getByRole('button', { name: `Hide ${para.class_name}`, exact: true }).click()
    const [from, to] = around(els.map((e) => e.bbox))
    await dragAt(page, from, to, { shift: true })

    // Everything but the hidden class, which cannot be gathered because it is not shown.
    const expected = els.filter((e) => e.class_name !== para.class_name)
    await expect(merged(page)).toHaveCount(expected.length)
    for (const el of expected) {
      await expect(page.locator(`[data-testid="region-box"][data-id="${el.id}"][data-merged]`))
        .toHaveCount(1)
    }
    await expect(page.locator(`[data-testid="region-box"][data-id="${para.id}"][data-merged]`))
      .toHaveCount(0)
  })

  test('the eye beside a heading hides and shows its whole category', async ({ page }) => {
    const { jobId, pageId } = await seedEditor(page)
    const els = await elements(jobId, pageId)
    const boxes = page.getByTestId('region-box')
    await expect(boxes).toHaveCount(els.length)

    // One class already hidden: the heading hides the rest rather than flipping each, and
    // showing the category again leaves that class hidden, also after a reload.
    await page.getByRole('button', { name: `Hide ${paragraph(els).class_name}`, exact: true }).click()
    await expect(boxes).toHaveCount(els.length - 1)
    await page.getByRole('button', { name: 'Hide all Content' }).click()
    await expect(boxes).toHaveCount(0)
    // The other categories keep their own eye.
    await expect(page.getByRole('button', { name: 'Hide all Lines' })).toBeVisible()

    await page.reload()
    await enterEditMode(page)
    await page.getByRole('button', { name: 'Show Content', exact: true }).click()
    await expect(boxes).toHaveCount(els.length - 1)
    await page.getByRole('button', { name: `Show ${paragraph(els).class_name}`, exact: true }).click()
    await expect(boxes).toHaveCount(els.length)

    // A region hidden from the list stays hidden through the same round trip.
    await page.getByRole('button', { name: 'Hide Paragraph 2' }).click()
    await page.getByRole('button', { name: 'Hide all Content' }).click()
    await expect(boxes).toHaveCount(0)
    await page.getByRole('button', { name: 'Show Content', exact: true }).click()
    await expect(boxes).toHaveCount(els.length - 1)
  })

  test('Fill tints the boxes and lines, and leaves the selected one clear', async ({ page }) => {
    const { jobId, pageId } = await seedEditor(page)
    const els = await elements(jobId, pageId)
    const box = page.locator(`[data-testid="region-box"][data-id="${paragraph(els).id}"]`)
    const lines = page.getByTestId('line-poly')
    const fills = () => lines.evaluateAll((all) => all.map((l) => l.getAttribute('fill')))
    const fill = page.getByRole('button', { name: 'Fill', exact: true })
    await expect(lines).not.toHaveCount(0)
    await page.mouse.move(0, 0)
    expect(new Set(await fills())).toEqual(new Set(['transparent']))
    await expect(box).toHaveAttribute('fill', 'transparent')

    await fill.click()
    await expect(box).not.toHaveAttribute('fill', 'transparent')
    const tinted = await fills()
    expect(tinted).not.toContain('transparent')
    // Neighbours in reading order never share a tint.
    expect(tinted.length).toBeGreaterThan(1)
    tinted.slice(1).forEach((f, i) => expect(f).not.toBe(tinted[i]))

    // Remembered, and shared with the view.
    await page.reload()
    await expect(page.getByTestId('view-box').first()).not.toHaveAttribute('fill', 'transparent')
    await enterEditMode(page)
    await expect(box).not.toHaveAttribute('fill', 'transparent')

    await clickAt(page, PARAGRAPH_GAP)
    await page.mouse.move(0, 0)
    await expect(box).toHaveAttribute('fill', 'transparent')

    await fill.click()
    expect(new Set(await fills())).toEqual(new Set(['transparent']))
  })

  test('Auto-fit boxes fits the page, then every box drawn, and undo takes the switch back (#265)', async ({ page }) => {
    const { jobId, pageId } = await seedEditor(page)
    const fitBoxes = page.getByRole('button', { name: 'Auto-fit boxes' })
    const onPage = async () => (await getPageDetail(jobId, pageId)).fit_boxes
    const boundsOf = (lines: { polygon: number[][] }[]) => {
      const [xs, ys] = [0, 1].map((axis) => lines.flatMap((l) => l.polygon.map((p) => p[axis])))
      return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)].map((v) => v.toFixed(5))
    }
    const boxes = async () => Object.fromEntries((await getPageDetail(jobId, pageId)).elements
      .filter((e: Element) => e.kind === 'content' && e.lines.length)
      .map((e: Element & { lines: { polygon: number[][] }[] }) =>
        [e.id, { box: e.bbox.map((v) => v.toFixed(5)), lines: boundsOf(e.lines) }]))

    const loose = await boxes()
    expect(Object.keys(loose)).toHaveLength(2)
    for (const { box, lines } of Object.values(loose) as { box: string[]; lines: string[] }[]) expect(box).not.toEqual(lines)
    await expect(fitBoxes).toHaveAttribute('aria-pressed', 'false')

    await fitBoxes.click()
    await expect(fitBoxes).toHaveAttribute('aria-pressed', 'true')
    await expect.poll(onPage).toBe(true)
    const fitted = await boxes()
    expect(Object.keys(fitted)).toEqual(Object.keys(loose))
    for (const { box, lines } of Object.values(fitted) as { box: string[]; lines: string[] }[]) expect(box).toEqual(lines)

    // A line drawn on empty paper, then a loose box around it: the box closes in on the line.
    const line = await drawLine(pageId, [[0.05, 0.86], [0.3, 0.86], [0.3, 0.9], [0.05, 0.9]])
    await page.reload()
    await enterEditMode(page)
    await expect(fitBoxes).toHaveAttribute('aria-pressed', 'true')
    await page.locator('[data-testid="pen-pill"][data-class="Paragraph"]').click()
    await dragAt(page, [0.02, 0.8], [0.4, 0.96])
    await expect.poll(async () => (await elements(jobId, pageId))
      .find((e) => e.kind === 'content' && e.lines.some((l) => l.id === line.id))?.bbox).toEqual([0.05, 0.86, 0.3, 0.9])

    await page.keyboard.press('ControlOrMeta+z')
    await expect.poll(boxes).toEqual(fitted)

    // Off leaves the boxes; undo of that turns it on again.
    await fitBoxes.click()
    await expect.poll(onPage).toBe(false)
    expect(await boxes()).toEqual(fitted)
    await page.keyboard.press('ControlOrMeta+z')
    await expect.poll(onPage).toBe(true)
    await expect(fitBoxes).toHaveAttribute('aria-pressed', 'true')
  })

  test('undoing Auto-fit boxes puts the boxes back as they were (#265)', async ({ page }) => {
    const { jobId, pageId } = await seedEditor(page)
    const fitBoxes = page.getByRole('button', { name: 'Auto-fit boxes' })
    const boxes = async () => (await elements(jobId, pageId)).map((e) => [e.id, e.bbox])
    const before = await boxes()

    await fitBoxes.click()
    await expect.poll(boxes).not.toEqual(before)
    await page.keyboard.press('ControlOrMeta+z')
    await expect.poll(boxes).toEqual(before)
    await expect(fitBoxes).toHaveAttribute('aria-pressed', 'false')
    expect((await getPageDetail(jobId, pageId)).fit_boxes).toBe(false)
  })

  test('the gathered set is deleted in one go', async ({ page }) => {
    const { jobId, pageId } = await seedEditor(page)
    const els = await elements(jobId, pageId)

    const [from, to] = around(els.map((e) => e.bbox))
    await dragAt(page, from, to, { shift: true })
    await expect(merged(page)).toHaveCount(els.length)

    await page.keyboard.press('Delete')
    // Backend oracle: every gathered box is gone, not just the one that was selected, and
    // their six lines are kept, Unassigned.
    await expect.poll(async () => (await elements(jobId, pageId)).filter((e) => e.kind !== 'orphan')).toHaveLength(0)
    expect(await pageLines(jobId, pageId)).toHaveLength(6)
    await expect(merged(page)).toHaveCount(0)
  })

  test('shift-clicking one box still just adds that one', async ({ page }) => {
    const { jobId, pageId } = await seedEditor(page)
    const els = await elements(jobId, pageId)
    const para = paragraph(els)

    await clickAt(page, PARAGRAPH_GAP, { shift: true })
    await expect(merged(page)).toHaveCount(1)
    await expect(merged(page)).toHaveAttribute('data-id', String(para.id))

    // Clicking it again takes it back off.
    await clickAt(page, PARAGRAPH_GAP, { shift: true })
    await expect(merged(page)).toHaveCount(0)
  })

  test('a corner of the frame scales the gathered boxes in one step, leaves their lines where they are, and turns nothing',
    async ({ page }) => {
      const { jobId, pageId } = await seedEditor(page)
      const els = await elements(jobId, pageId)
      const homes = (all: Element[]) => all.map((e) => [e.id, e.lines.map((l) => l.id)])

      const [from, to] = around(els.map((e) => e.bbox))
      await dragAt(page, from, to, { shift: true })
      await expect(merged(page)).toHaveCount(2)
      await expect(page.getByTestId('group-handle')).toHaveCount(8)
      // Upright boxes stay upright: the frame offers no turn.
      await expect(page.getByTestId('group-rotate-handle')).toHaveCount(0)

      // The stub's Header and Paragraph span [0.1, 0.05] to [0.9, 0.85]; the bottom right
      // corner pulled to [0.8, 0.8] scales them by 7/8 across and 15/16 top to bottom.
      expect(els.map((e) => e.bbox)).toEqual([[0.1, 0.05, 0.9, 0.15], [0.1, 0.2, 0.9, 0.85]])
      await dragAt(page, [0.9, 0.85], [0.8, 0.8])
      await expect.poll(async () => (await elements(jobId, pageId)).map((e) => e.bbox)).toEqual([
        [0.1, 0.05, 0.8, 0.14375], [0.1, 0.190625, 0.8, 0.8],
      ].map((box) => box.map((v) => expect.closeTo(v, 2))))
      expect(homes(await elements(jobId, pageId))).toEqual(homes(els))

      await page.keyboard.press('ControlOrMeta+z')
      await expect.poll(async () => (await elements(jobId, pageId)).map((e) => e.bbox)).toEqual(els.map((e) => e.bbox))

      // Lines gathered instead do offer the turn.
      await page.keyboard.press('Escape')
      const [first, second] = els[1].lines as unknown as { polygon: [number, number][] }[]
      await clickAt(page, center(first.polygon))
      await clickAt(page, center(second.polygon), { shift: true })
      await expect(page.getByTestId('group-rotate-handle')).toHaveCount(1)
    })

  test.describe('on a touch screen', () => {
    test.use({ hasTouch: true })

    test('Multi gathers boxes and leaves their frame to scale freely, where Snap keeps its proportions', async ({ page }) => {
      const { jobId, pageId } = await seedEditor(page)
      const els = await elements(jobId, pageId)
      const bboxes = async () => (await elements(jobId, pageId)).map((e) => e.bbox)
      const near = (boxes: number[][]) => boxes.map((box) => box.map((v) => expect.closeTo(v, 2)))

      await page.getByTestId('toggle-multi-select').click()
      const [from, to] = around(els.map((e) => e.bbox))
      await dragAt(page, from, to)
      await expect(merged(page)).toHaveCount(2)

      // Multi still on, the corner pulled to [0.8, 0.8] scales by 7/8 across and 15/16 top
      // to bottom, as it does without it.
      await dragAt(page, [0.9, 0.85], [0.8, 0.8])
      await expect.poll(bboxes).toEqual(near([[0.1, 0.05, 0.8, 0.14375], [0.1, 0.190625, 0.8, 0.8]]))

      await page.keyboard.press('ControlOrMeta+z')
      await expect.poll(bboxes).toEqual(els.map((e) => e.bbox))

      // Snap stands for Shift: the same pull scales by 15/16 both ways.
      await page.getByTestId('toggle-multi-select').click()
      await page.getByTestId('toggle-snap-angle').click()
      await expect(page.getByTestId('group-handle')).toHaveCount(8)
      await dragAt(page, [0.9, 0.85], [0.8, 0.8])
      await expect.poll(bboxes).toEqual(near([[0.1, 0.05, 0.85, 0.14375], [0.1, 0.190625, 0.85, 0.8]]))
    })
  })
})

test.describe('Scenario: choosing what the pen draws', () => {
  // The pills carry their digit hint in the label, so their name is not a stable handle.
  const pill = (page: import('@playwright/test').Page, name: string) =>
    page.locator(`[data-testid="pen-pill"][data-class="${name}"]`)

  test('the rail says what the next stroke is, not what happens to be selected', async ({ page }) => {
    const { jobId, pageId } = await seedEditor(page)

    // Select a line, which no class pill can describe, and load the Paragraph pen.
    await clickAt(page, [0.5, 0.5])
    await expect(page.getByTestId('line-vertex-handle')).toHaveCount(4)
    await pill(page, 'Line').click()
    await expect(pill(page, 'Line')).toHaveAttribute('aria-pressed', 'true')
    await pill(page, 'Paragraph').click()
    await expect(pill(page, 'Paragraph')).toHaveAttribute('aria-pressed', 'true')
    await expect(pill(page, 'Line')).toHaveAttribute('aria-pressed', 'false')

    // And the stroke agrees with the rail.
    await dragAt(page, [0.03, 0.3], [0.08, 0.55])
    await expect.poll(async () => (await elements(jobId, pageId)).length).toBe(3)
    const drawn = (await elements(jobId, pageId)).find((e) => e.bbox[2] < 0.1)!
    expect(drawn.class_name).toBe('Paragraph')
    // What was drawn is what is now selected: eight box handles, and no line handles.
    await expect(page.getByTestId('element-handle')).toHaveCount(8)
    await expect(page.getByTestId('line-vertex-handle')).toHaveCount(0)
  })

  test('two clicks draw the same box a drag would', async ({ page }) => {
    const { jobId, pageId } = await seedEditor(page)

    await pill(page, 'Paragraph').click()
    await clickAt(page, [0.03, 0.3])
    await expect(page.getByTestId('box-draft-corner')).toBeVisible()
    await clickAt(page, [0.08, 0.55])
    await expect(page.getByTestId('box-draft-corner')).toHaveCount(0)

    await expect.poll(async () => (await elements(jobId, pageId)).length).toBe(3)
    const drawn = (await elements(jobId, pageId)).find((e) => e.bbox[2] < 0.1)!
    expect(drawn.class_name).toBe('Paragraph')
    const target = [0.03, 0.3, 0.08, 0.55]
    drawn.bbox.forEach((v, i) => expect(Math.abs(v - target[i])).toBeLessThan(0.02))
  })

  test('Escape abandons a box that is half drawn', async ({ page }) => {
    const { jobId, pageId } = await seedEditor(page)

    await pill(page, 'Paragraph').click()
    await clickAt(page, [0.03, 0.3])
    await expect(page.getByTestId('box-draft-corner')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('box-draft-corner')).toHaveCount(0)

    // The next click is a first click again, not the finish of the abandoned one.
    await clickAt(page, [0.08, 0.55])
    await expect(page.getByTestId('box-draft-corner')).toBeVisible()
    await expect.poll(async () => (await elements(jobId, pageId)).length).toBe(2)
  })

  test('putting the pen down lets a drag pick boxes out instead of drawing one', async ({ page }) => {
    const { jobId, pageId } = await seedEditor(page)
    const els = await elements(jobId, pageId)

    await page.getByTestId('tool-select').click()
    await expect(page.getByTestId('tool-select')).toHaveAttribute('aria-pressed', 'true')
    await expect(pill(page, 'Paragraph')).toHaveAttribute('aria-pressed', 'false')

    // A sweep over the whole page gathers what it covers and draws nothing.
    const pad = 0.01
    await dragAt(page,
      [Math.min(...els.map((e) => e.bbox[0])) - pad, Math.min(...els.map((e) => e.bbox[1])) - pad],
      [Math.max(...els.map((e) => e.bbox[2])) + pad, Math.max(...els.map((e) => e.bbox[3])) + pad])
    await expect(page.locator('[data-testid="region-box"][data-merged]')).toHaveCount(els.length)
    await expect.poll(async () => (await elements(jobId, pageId)).length).toBe(els.length)

    // Paired: the same stroke with the pen loaded does draw.
    await page.keyboard.press('Escape')
    await pill(page, 'Paragraph').click()
    await dragAt(page, [0.03, 0.3], [0.08, 0.55])
    await expect.poll(async () => (await elements(jobId, pageId)).length).toBe(els.length + 1)
  })

  test('a drag that leaves the scan over the rail is still measured on the scan', async ({ page }) => {
    // The clean scan is parked out of sight under the rail: the pointer over the rail is over
    // that scan's box, and must not be measured against it.
    const { jobId, pageId } = await seedEditor(page)
    const els = await elements(jobId, pageId)
    await page.getByTestId('tool-select').click()

    const pad = 0.01
    const start = await toPixels(page,
      [Math.max(...els.map((e) => e.bbox[2])) + pad, Math.max(...els.map((e) => e.bbox[3])) + pad])
    const top = await toPixels(page, [0, Math.min(...els.map((e) => e.bbox[1])) - pad])
    const pane = (await page.getByTestId('overlay-pane').boundingBox())!
    const parked = (await page.getByTestId('scan-pane').boundingBox())!
    const overRail = { x: pane.x - 60, y: top.y }
    expect(overRail.x).toBeGreaterThan(Math.max(0, parked.x))
    expect(overRail.x).toBeLessThan(parked.x + parked.width)
    expect(overRail.y).toBeGreaterThan(parked.y)

    await dragPixels(page, start, overRail)

    await expect(page.locator('[data-testid="region-box"][data-merged]')).toHaveCount(els.length)
  })

  test('the selected box is reclassed from its own control', async ({ page }) => {
    const { jobId, pageId } = await seedEditor(page)

    await clickAt(page, PARAGRAPH_GAP)
    await expect(page.getByTestId('element-handle')).toHaveCount(8)
    await expect(page.getByTestId('selected-class')).toHaveValue('Paragraph')
    // Loading a pen leaves the selection's class alone.
    await pill(page, 'Header').click()

    await page.getByTestId('selected-class').selectOption('BigParagraph')
    await expect
      .poll(async () => (await elements(jobId, pageId)).map((e) => e.class_name).sort())
      .toEqual(['BigParagraph', 'Header'])
    // The pen is untouched: reclassing is not choosing what to draw next.
    await expect(pill(page, 'Header')).toHaveAttribute('aria-pressed', 'true')
  })

  test('the Select tool picks a box whatever pen was left loaded', async ({ page }) => {
    const { jobId, pageId } = await seedEditor(page)

    // What drawing lines leaves behind: the Line pen loaded, and its class hidden to
    // read the scan underneath. The pen says what Draw would draw, not what Select
    // may pick up.
    await page.getByTestId('line-pen-box').click()
    await expect(page.getByTestId('line-poly')).toHaveCount(6)
    await page.getByRole('button', { name: 'Hide Line' }).click()
    await expect(page.getByTestId('line-poly')).toHaveCount(0)

    await page.getByTestId('tool-select').click()
    await clickAt(page, PARAGRAPH_GAP)

    // Selected outright - not swept into the merge set, which is what a click does
    // when nothing under it was pickable.
    await expect(page.getByTestId('element-handle')).toHaveCount(8)
    await expect(page.locator('[data-testid="region-box"][data-merged]')).toHaveCount(0)

    const before = paragraph(await elements(jobId, pageId)).bbox
    await dragAt(page, [before[2], before[3]], [0.95, 0.9])
    await expect
      .poll(async () => paragraph(await elements(jobId, pageId)).bbox.slice(2))
      .toEqual([expect.closeTo(0.95, 1), expect.closeTo(0.9, 1)])
  })
})

test.describe('Scenario: the readings list after the listed region is gone', () => {
  // Clicking a line on the page narrows the readings list to its region. When that region
  // is then removed - deleted, deleted as part of a gathered set, or undone out of
  // existence - there is nothing left to list for it, and the list has to be the page's
  // again, with the lines that remain, rather than an emptied list of a region nobody can
  // select any more.
  const paragraphLine = async (jobId: string, pageId: number): Promise<{ polygon: [number, number][] }> =>
    (await getPageDetail(jobId, pageId)).elements
      .find((e: { class_name: string }) => e.class_name === 'Paragraph')!.lines[0]
  const headerRows = (page: import('@playwright/test').Page) =>
    page.getByTestId('line-row').filter({ hasText: 'Sample Header line' })
  const gathered = (page: import('@playwright/test').Page) =>
    page.locator('[data-testid="region-box"][data-merged]')

  test('deleting the listed region lists the page again', async ({ page }) => {
    const jobId = await seedCompletedJob(uniqueName('Delete listed region'), 1, LANDSCAPE)
    const [pageId] = await jobPageIds(jobId)
    await openViewer(page, jobId, pageId)
    const rows = page.getByTestId('line-row')
    await clickAt(page, center((await paragraphLine(jobId, pageId)).polygon))
    await expect(rows).toHaveCount(3)
    await expect(headerRows(page)).toHaveCount(0)

    await enterEditMode(page)
    await clickAt(page, PARAGRAPH_GAP)
    const para = paragraph(await elements(jobId, pageId))
    await expect(page.locator(`[data-testid="region-box"][data-id="${para.id}"]`)).toHaveCount(1)
    await page.keyboard.press('Delete')
    await expect.poll(async () => (await elements(jobId, pageId)).map((e) => e.class_name).sort())
      .toEqual(['Header', 'Unassigned'])

    // The page's lines are listed - the box's own, now Unassigned, among them; nothing says
    // "No lines yet.".
    await expect(headerRows(page)).toHaveCount(3)
    await expect(rows).toHaveCount(6)
    await expect(page.getByText('No lines yet.')).toHaveCount(0)
    await expect(page.locator(`[data-testid="region-box"][data-id="${para.id}"]`)).toHaveCount(0)
  })

  test('deleting a gathered set that holds the listed region lists the page again', async ({ page }) => {
    const jobId = await seedCompletedJob(uniqueName('Delete gathered listed region'), 1, LANDSCAPE)
    const [pageId] = await jobPageIds(jobId)
    await openViewer(page, jobId, pageId)
    const rows = page.getByTestId('line-row')
    await clickAt(page, center((await paragraphLine(jobId, pageId)).polygon))
    await expect(rows).toHaveCount(3)

    await enterEditMode(page)
    await clickAt(page, PARAGRAPH_GAP, { shift: true })
    await expect(gathered(page)).toHaveCount(1)
    await page.keyboard.press('Delete')
    await expect.poll(async () => (await elements(jobId, pageId)).map((e) => e.class_name).sort())
      .toEqual(['Header', 'Unassigned'])

    await expect(headerRows(page)).toHaveCount(3)
    await expect(rows).toHaveCount(6)
    await expect(page.getByText('No lines yet.')).toHaveCount(0)
  })

  test('undoing the box that was selected lists the page again', async ({ page }) => {
    const jobId = await seedCompletedJob(uniqueName('Undo selected box'), 1, LANDSCAPE)
    const [pageId] = await jobPageIds(jobId)
    await openViewer(page, jobId, pageId)
    const rows = page.getByTestId('line-row')
    await clickAt(page, center((await paragraphLine(jobId, pageId)).polygon))
    await expect(rows).toHaveCount(3)

    // A box drawn now is selected, and an empty box has nothing to list - that is the one
    // honest "No lines yet.".
    await enterEditMode(page)
    await page.locator('[data-testid="pen-pill"][data-class="Paragraph"]').click()
    await dragAt(page, [0.03, 0.3], [0.08, 0.55])
    await expect.poll(async () => (await elements(jobId, pageId)).length).toBe(3)
    await expect(page.getByText('No lines yet.')).toBeVisible()

    await page.keyboard.press('Control+z')
    await expect.poll(async () => (await elements(jobId, pageId)).length).toBe(2)
    await expect(rows).toHaveCount(6)
    await expect(headerRows(page)).toHaveCount(3)
    await expect(page.getByText('No lines yet.')).toHaveCount(0)
  })
})

test.describe('Scenario: boxing the lines of a page that skipped layout', () => {
  test('a box drawn over unassigned lines takes them in, and one undo hands them back', async ({ page }) => {
    const jobId = await seedJobWithoutLayout(uniqueName('Boxing lines'))
    const [pageId] = await jobPageIds(jobId)
    const homes = async () => {
      const detail = await getPageDetail(jobId, pageId)
      return Object.fromEntries(detail.elements.flatMap((e: Element & { lines: { id: number }[] }) =>
        e.lines.map((l) => [l.id, e.kind === 'orphan' ? 'Unassigned' : `${e.class_name} ${e.id}`])))
    }
    const lines = await pageLines(jobId, pageId)
    expect(lines).toHaveLength(6)
    expect(new Set(Object.values(await homes()))).toEqual(new Set(['Unassigned']))
    // The first three lines from the top, and a box that holds exactly their centres.
    const ys = (l: { polygon: number[][] }) => l.polygon.map((p) => p[1])
    const sorted = [...lines].sort((a, b) => Math.min(...ys(a)) - Math.min(...ys(b)))
    const top = sorted.slice(0, 3)
    const xs = lines.flatMap((l) => l.polygon.map((p) => p[0]))
    const box = [Math.min(...xs) - 0.02, Math.min(...ys(top[0])) - 0.01,
                 Math.max(...xs) + 0.02, Math.max(...ys(top[2])) + 0.005]

    await openViewer(page, jobId, pageId)
    await enterEditMode(page)
    await page.locator('[data-testid="pen-pill"][data-class="Paragraph"]').click()
    await dragAt(page, [box[0], box[1]], [box[2], box[3]])

    await expect.poll(async () => (await elements(jobId, pageId)).filter((e) => e.kind === 'content')).toHaveLength(1)
    const drawn = (await elements(jobId, pageId)).find((e) => e.kind === 'content')!
    const expected = Object.fromEntries(sorted.map((l, i) => [l.id, i < 3 ? `Paragraph ${drawn.id}` : 'Unassigned']))
    await expect.poll(homes).toEqual(expected)
    await expect(page.getByTestId('region-label')).toHaveText(['Paragraph'])

    await page.keyboard.press('ControlOrMeta+z')
    await expect.poll(async () => (await elements(jobId, pageId)).filter((e) => e.kind === 'content')).toHaveLength(0)
    await expect.poll(async () => new Set(Object.values(await homes()))).toEqual(new Set(['Unassigned']))
  })

  test('gathered lines and a class key make a box that fits them exactly, and one undo takes it away', async ({ page }) => {
    const jobId = await seedJobWithoutLayout(uniqueName('Wrapping lines'))
    const [pageId] = await jobPageIds(jobId)
    const homes = async () => {
      const detail = await getPageDetail(jobId, pageId)
      return Object.fromEntries(detail.elements.flatMap((e: Element & { lines: { id: number }[] }) =>
        e.lines.map((l) => [l.id, e.kind === 'orphan' ? 'Unassigned' : `${e.class_name} ${e.id}`])))
    }
    const lines = await pageLines(jobId, pageId)
    const ys = (l: { polygon: number[][] }) => l.polygon.map((p) => p[1])
    const sorted = [...lines].sort((a, b) => Math.min(...ys(a)) - Math.min(...ys(b)))
    const top = sorted.slice(0, 3)
    const corners = top.flatMap((l) => l.polygon)
    const bounds = [Math.min(...corners.map((p) => p[0])), Math.min(...corners.map((p) => p[1])),
                    Math.max(...corners.map((p) => p[0])), Math.max(...corners.map((p) => p[1]))]

    await openViewer(page, jobId, pageId)
    await enterEditMode(page)
    const paragraphPen = page.locator('[data-testid="pen-pill"][data-class="Paragraph"]')
    const digit = await paragraphPen.getAttribute('title')
    expect(digit).toMatch(/^[0-9]$/)
    await dragAt(page, [bounds[0] - 0.01, bounds[1] - 0.005], [bounds[2] + 0.01, bounds[3] + 0.003], { shift: true })
    await expect(page.locator('[data-testid="line-poly"][data-merged]')).toHaveCount(3)
    await expect(page.getByText('3 lines selected · a class key boxes them · m merges · Entf deletes · Esc clears'))
      .toBeVisible()

    await page.keyboard.press(digit!)

    await expect.poll(async () => (await elements(jobId, pageId)).filter((e) => e.kind === 'content')).toHaveLength(1)
    const drawn = (await elements(jobId, pageId)).find((e) => e.kind === 'content')!
    expect(drawn.class_name).toBe('Paragraph')
    drawn.bbox.forEach((v, i) => expect(v).toBeCloseTo(bounds[i], 3))
    await expect.poll(homes).toEqual(
      Object.fromEntries(sorted.map((l, i) => [l.id, i < 3 ? `Paragraph ${drawn.id}` : 'Unassigned'])))
    await expect(page.locator('[data-testid="line-poly"][data-merged]')).toHaveCount(0)

    await page.keyboard.press('ControlOrMeta+z')
    await expect.poll(async () => (await elements(jobId, pageId)).filter((e) => e.kind === 'content')).toHaveLength(0)
    await expect.poll(async () => new Set(Object.values(await homes()))).toEqual(new Set(['Unassigned']))
  })

  test('gathered boxes and a container class get a container around them, and their lines stay', async ({ page }) => {
    const { jobId, pageId } = await seedEditor(page)
    const before = await elements(jobId, pageId)
    const content = before.filter((e) => e.kind === 'content')
    expect(content.map((e) => e.class_name).sort()).toEqual(['Header', 'Paragraph'])
    const linesBefore = await pageLines(jobId, pageId)
    const bounds = [0, 1, 2, 3].map((i) => (i < 2 ? Math.min : Math.max)(...content.map((e) => e.bbox[i])))

    await dragAt(page, [bounds[0] - 0.01, bounds[1] - 0.01], [bounds[2] + 0.01, bounds[3] + 0.01], { shift: true })
    await expect(page.locator('[data-testid="region-box"][data-merged]')).toHaveCount(2)
    await expect(page.getByText('2 boxes selected · a class key boxes them · m merges · Entf deletes · Esc clears'))
      .toBeVisible()
    await page.locator('[data-testid="pen-pill"][data-class="Column"]').click()

    await expect.poll(async () => (await elements(jobId, pageId)).filter((e) => e.class_name === 'Column')).toHaveLength(1)
    const column = (await elements(jobId, pageId)).find((e) => e.class_name === 'Column')!
    column.bbox.forEach((v, i) => expect(v).toBeCloseTo(bounds[i], 3))
    const homeOf = (ls: { id: number; element_id?: number }[]) => Object.fromEntries(ls.map((l) => [l.id, l.element_id]))
    expect(homeOf(await pageLines(jobId, pageId))).toEqual(homeOf(linesBefore))

    await page.keyboard.press('ControlOrMeta+z')
    await expect.poll(async () => (await elements(jobId, pageId)).filter((e) => e.class_name === 'Column')).toHaveLength(0)
    expect((await elements(jobId, pageId)).map((e) => e.id).sort()).toEqual(before.map((e) => e.id).sort())
  })
})

test.describe('Scenario: letting go of a selection with the select tool', () => {
  const EMPTY: [number, number] = [0.02, 0.98]

  test('a click on an empty spot clears a selected box and a selected line, and changes nothing (#256)', async ({ page }) => {
    const { jobId, pageId } = await seedEditor(page)
    const before = await elements(jobId, pageId)
    const boxHandles = page.getByTestId('element-handle')
    const lineHandles = page.getByTestId('line-vertex-handle')

    await clickAt(page, PARAGRAPH_GAP)
    await expect(boxHandles).toHaveCount(8)
    await clickAt(page, EMPTY)
    await expect(boxHandles).toHaveCount(0)

    const [line] = await pageLines(jobId, pageId)
    await clickAt(page, center(line.polygon as [number, number][]))
    await expect(lineHandles).toHaveCount(4)
    // Shift adds to what is picked, so a miss with it held keeps the line.
    await clickAt(page, EMPTY, { shift: true })
    await expect(lineHandles).toHaveCount(4)
    await clickAt(page, EMPTY)
    await expect(lineHandles).toHaveCount(0)

    await expect(page.getByText('Layout complete')).toBeVisible()
    expect(await elements(jobId, pageId)).toEqual(before)
  })
})

test.describe('Scenario: picking and boxing text lines', () => {
  const bounds = (polygon: number[][]) => {
    const [xs, ys] = [polygon.map((p) => p[0]), polygon.map((p) => p[1])]
    return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]
  }
  const picked = (page: import('@playwright/test').Page) => page.locator('[data-testid="line-poly"][data-merged]')

  test('the selection box takes every line it touches, lit up while dragging, and no box around them (#260)', async ({ page }) => {
    const { jobId, pageId } = await seedEditor(page)
    const before = await elements(jobId, pageId)
    const inParagraph = (await getPageDetail(jobId, pageId)).elements
      .find((e: Element) => e.class_name === 'Paragraph').lines as { id: number; polygon: number[][] }[]
    const [first, second] = [...inParagraph].sort((a, b) => bounds(a.polygon)[1] - bounds(b.polygon)[1])
    const [left, top] = bounds(first.polygon)
    const [, , right, bottom] = bounds(second.polygon)
    const middle = (left + right) / 2
    // A narrow strip across two lines, reaching past neither end of them.
    const from = await toPixels(page, [middle - 0.03, top + 0.005])
    const to = await toPixels(page, [middle + 0.03, bottom - 0.005])

    await page.keyboard.down('Shift')
    await page.mouse.move(from.x, from.y)
    await page.mouse.down()
    await page.mouse.move(to.x, to.y, { steps: 6 })
    await expect(page.locator('[data-testid="line-poly"][data-caught]')).toHaveCount(2)
    await expect(picked(page)).toHaveCount(0)
    await page.mouse.up()
    await page.keyboard.up('Shift')

    await expect(picked(page)).toHaveCount(2)
    expect(await picked(page).evaluateAll((els) => els.map((el) => Number(el.getAttribute('data-id'))).sort((a, b) => a - b)))
      .toEqual([first.id, second.id].sort((a, b) => a - b))
    await expect(page.locator('[data-testid="region-box"][data-merged]')).toHaveCount(0)
    await expect(page.locator('[data-caught]')).toHaveCount(0)
    expect(await elements(jobId, pageId)).toEqual(before)
  })

  test('a click inside a sloping line picks it and not its neighbour, zoomed in as well (#263)', async ({ page }) => {
    const jobId = await seedJobWithoutPipeline(uniqueName('Sloping lines'))
    const [pageId] = await jobPageIds(jobId)
    // Three close lines falling to the right; the last is the smallest and its upright box
    // reaches up into the second.
    for (const [top, right] of [[0.3, 0.95], [0.326, 0.95], [0.352, 0.94]]) {
      await drawLine(pageId, [[0.05, top], [right, top + 0.02], [right, top + 0.042], [0.05, top + 0.022]])
    }
    const [first, second, third] = [...await pageLines(jobId, pageId)]
      .sort((a, b) => a.polygon[0][1] - b.polygon[0][1]).map((l) => l.id)
    const line = (id: number) => page.locator(`[data-testid="line-poly"][data-id="${id}"]`)
    const inFirst: [number, number] = [0.88, 0.329]
    const inSecond: [number, number] = [0.88, 0.355]
    await openViewer(page, jobId, pageId)
    await enterEditMode(page)
    await expect(page.getByTestId('line-poly')).toHaveCount(3)

    const pickBoth = async () => {
      await clickAt(page, inSecond)
      await expect(line(second)).toHaveCount(0) // a selected line is drawn with its handles instead
      await expect(line(third)).toHaveCount(1)
      await page.keyboard.press('Escape')
      await expect(line(second)).toHaveCount(1)

      await clickAt(page, inFirst)
      await expect(line(first)).toHaveCount(0)
      await clickAt(page, inSecond, { shift: true })
      await expect(picked(page)).toHaveCount(2)
      expect(await picked(page).evaluateAll((els) => els.map((el) => Number(el.getAttribute('data-id'))).sort((a, b) => a - b)))
        .toEqual([first, second].sort((a, b) => a - b))
      await page.keyboard.press('Escape')
      await expect(picked(page)).toHaveCount(0)
      await page.keyboard.press('Escape')
      await expect(line(first)).toHaveCount(1)
    }
    await pickBoth()

    const at = await toPixels(page, inSecond)
    await page.mouse.move(at.x, at.y)
    await page.keyboard.down('Control')
    for (let i = 0; i < 4; i++) await page.mouse.wheel(0, -600)
    await page.keyboard.up('Control')
    await expect.poll(() => scanZoom(page)).toBeGreaterThan(2)
    await pickBoth()
  })

  test('a curved line is picked by its polygon, not by the rectangle around it (#263)', async ({ page }) => {
    const jobId = await seedJobWithoutPipeline(uniqueName('Curved line'))
    const [pageId] = await jobPageIds(jobId)
    const arch = [[0.1, 0.4], [0.3, 0.3], [0.7, 0.3], [0.9, 0.4], [0.9, 0.44], [0.7, 0.34], [0.3, 0.34], [0.1, 0.44]]
    await drawLine(pageId, arch)
    const [{ id, polygon }] = await pageLines(jobId, pageId)
    expect(polygon).toHaveLength(8)
    await openViewer(page, jobId, pageId)
    await enterEditMode(page)
    const drawn = page.locator(`[data-testid="line-poly"][data-id="${id}"]`)
    const handles = page.getByTestId('line-vertex-handle')
    await expect(drawn).toHaveCount(1)

    // In the hollow under the arch: inside its rectangle, outside its polygon.
    await clickAt(page, [0.5, 0.39])
    await expect(handles).toHaveCount(0)
    await expect(drawn).toHaveCount(1)

    await clickAt(page, [0.5, 0.32])
    await expect(handles).toHaveCount(8)
    await expect(drawn).toHaveCount(0)

    // Selected, it still lets go of a click in the hollow.
    await clickAt(page, [0.5, 0.39])
    await expect(handles).toHaveCount(0)
    await expect(drawn).toHaveCount(1)
  })

  test('where two lines overlap a click takes the one it is deeper in, a second click the other (#263)', async ({ page }) => {
    const jobId = await seedJobWithoutPipeline(uniqueName('Overlapping lines'))
    const [pageId] = await jobPageIds(jobId)
    // The lower line is the smaller one; they share the strip from 0.36 to 0.4.
    await drawLine(pageId, [[0.1, 0.3], [0.9, 0.3], [0.9, 0.4], [0.1, 0.4]])
    await drawLine(pageId, [[0.1, 0.36], [0.7, 0.36], [0.7, 0.44], [0.1, 0.44]])
    const [upper, lower] = [...await pageLines(jobId, pageId)]
      .sort((a, b) => a.polygon[0][1] - b.polygon[0][1]).map((l) => l.id)
    const line = (id: number) => page.locator(`[data-testid="line-poly"][data-id="${id}"]`)
    await openViewer(page, jobId, pageId)
    await enterEditMode(page)
    await expect(page.getByTestId('line-poly')).toHaveCount(2)

    // A selected line is drawn with its handles instead of as one of the others.
    await clickAt(page, [0.3, 0.37])
    await expect(line(upper)).toHaveCount(0)
    await expect(line(lower)).toHaveCount(1)
    await clickAt(page, [0.3, 0.37])
    await expect(line(lower)).toHaveCount(0)
    await expect(line(upper)).toHaveCount(1)

    // Just outside both, a click picks neither and lets go.
    await clickAt(page, [0.3, 0.297])
    await expect(page.getByTestId('line-poly')).toHaveCount(2)
    await expect(page.getByTestId('line-vertex-handle')).toHaveCount(0)
    await clickAt(page, [0.3, 0.39])
    await expect(line(lower)).toHaveCount(0)
    await expect(line(upper)).toHaveCount(1)
  })

  test('with the Select tool a class key boxes one selected line; with the Draw tool it only loads the pen (#261)', async ({ page }) => {
    const jobId = await seedJobWithoutLayout(uniqueName('Boxing a header'))
    const [pageId] = await jobPageIds(jobId)
    const boxes = async () => (await elements(jobId, pageId)).filter((e) => e.kind === 'content')
    const line = [...await pageLines(jobId, pageId)].sort((a, b) => bounds(a.polygon)[1] - bounds(b.polygon)[1])[0]
    await openViewer(page, jobId, pageId)
    await enterEditMode(page)
    const pen = page.locator('[data-testid="pen-pill"][data-class="Header"]')
    const digit = (await pen.getAttribute('title'))!
    expect(digit).toMatch(/^[0-9]$/)

    await clickAt(page, center(line.polygon as [number, number][]))
    await expect(page.getByTestId('line-vertex-handle')).toHaveCount(4)
    await expect(page.getByText('drag to edit · a class key boxes this line · s split · Entf delete · Esc clears')).toBeVisible()
    await page.keyboard.press('d')
    await page.keyboard.press(digit)
    await expect(pen).toHaveAttribute('aria-pressed', 'true')
    expect(await boxes()).toEqual([])

    await page.keyboard.press('v')
    await expect(page.getByTestId('line-vertex-handle')).toHaveCount(4)
    await page.keyboard.press(digit)
    await expect.poll(async () => (await boxes()).map((e) => e.class_name)).toEqual(['Header'])
    const [drawn] = await boxes()
    drawn.bbox.forEach((v, i) => expect(v).toBeCloseTo(bounds(line.polygon)[i], 3))
    const held = (await getPageDetail(jobId, pageId)).elements.find((e: Element) => e.class_name === 'Header').lines
    expect(held.map((l: { id: number }) => l.id)).toEqual([line.id])

    await page.keyboard.press('ControlOrMeta+z')
    await expect.poll(boxes).toEqual([])
  })
})
