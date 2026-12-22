import { test, expect } from '../helpers/test'
import { jobPageIds, pageLines, seedCompletedJob, uniqueName } from '../helpers/api'
import { LANDSCAPE, center, clickAt, enterEditMode, openViewer } from '../helpers/viewer'

interface Box { x: number; y: number; width: number; height: number }

const BUTTONS = ['loupe-true-scale', 'line-rotate-ccw', 'line-rotate-cw']

const overlap = (a: Box, b: Box) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height

for (const { hasTouch, size } of [{ hasTouch: false, size: 32 }, { hasTouch: true, size: 44 }]) {
  test.describe(`Scenario: the loupe's buttons ${hasTouch ? 'under a finger' : 'with a mouse'}`, () => {
    test.use({ hasTouch })

    // The loupe's smallest height, and the one it opens at.
    for (const height of [56, 80]) {
      test(`none covers another in a loupe ${height}px tall, and each does its own work`, async ({ page }) => {
        await page.addInitScript((px) => localStorage.setItem('deeplabel.loupeHeight', String(px)), height)
        const jobId = await seedCompletedJob(uniqueName('Loupe buttons'), 1, LANDSCAPE)
        const [pageId] = await jobPageIds(jobId)
        await openViewer(page, jobId, pageId)
        await enterEditMode(page)
        const line = (await pageLines(jobId, pageId))[5]
        await clickAt(page, center(line.polygon))

        const loupe = (await page.getByTestId('line-loupe').boundingBox())!
        expect(loupe.height).toBe(height)
        const boxes: Box[] = []
        for (const id of BUTTONS) boxes.push((await page.getByTestId(id).boundingBox())!)
        const [trueScale, ccw, cw] = boxes
        expect([overlap(trueScale, ccw), overlap(trueScale, cw), overlap(ccw, cw)]).toEqual([false, false, false])
        // One row, the turn buttons last, whole inside the loupe.
        expect(boxes.map((box) => [box.width, box.height])).toEqual(BUTTONS.map(() => [size, size]))
        expect(boxes.map((box) => box.y)).toEqual(BUTTONS.map(() => cw.y))
        expect(trueScale.x).toBeLessThan(ccw.x)
        expect(ccw.x).toBeLessThan(cw.x)
        expect(cw.y + cw.height).toBeLessThanOrEqual(loupe.y + loupe.height)

        const crop = page.getByTestId('loupe-crop')
        await expect(crop).toHaveAttribute('data-true-scale', 'false')
        await page.getByTestId('loupe-true-scale').click()
        await expect(crop).toHaveAttribute('data-true-scale', 'true')

        const orientation = async () => (await pageLines(jobId, pageId)).find((l) => l.id === line.id)!.orientation
        expect(await orientation()).toBe(0)
        await page.getByTestId('line-rotate-cw').click()
        await expect.poll(orientation).toBe(90)
        await expect(crop).toHaveAttribute('data-true-scale', 'true')
      })
    }
  })
}
