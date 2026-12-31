import { test, expect } from '../helpers/test'
import {
  createGroup, createJobWithoutLayout, getJob, getPageDetail, importStubModel, jobPageIds, moveJobToGroup, uniqueName,
  waitForJobStatus,
} from '../helpers/api'
import { openSettings, saveSettings } from '../helpers/dataset-settings'
import { scanPng } from '../helpers/image'
import { openViewer } from '../helpers/viewer'

interface OutlinedLine { id: number; polygon: number[][]; cut: { outline: number[][]; size: number[] } | null }

const linesOf = async (jobId: string): Promise<OutlinedLine[]> => {
  const [pageId] = await jobPageIds(jobId)
  return (await getPageDetail(jobId, pageId)).elements.flatMap((e: { lines: OutlinedLine[] }) => e.lines)
}
const curvedDetector = () => importStubModel('lines', uniqueName('Curved lines'), 'stub-curved')

test.describe('Scenario: bent lines as noodles (#259)', () => {
  test('a new dataset gets noodles, its bent lines are straightened, and Boxes changes the cut but no outline',
    async ({ page }) => {
      const name = uniqueName('Noodles')
      const jobId = await createJobWithoutLayout(name, curvedDetector(), 1)
      await waitForJobStatus(jobId, 'done')
      expect((await getJob(jobId)).line_shape).toBe('noodle')
      const noodles = await linesOf(jobId)
      // The last three are under three times as long as they are high, too short to straighten.
      expect(noodles.map((l) => [l.polygon.length, l.cut !== null]))
        .toEqual([true, true, true, false, false, false].map((straightened) => [26, straightened]))

      const [pageId] = await jobPageIds(jobId)
      await openViewer(page, jobId, pageId)
      await page.getByTestId('line-row').first().hover()
      const crop = page.getByTestId('line-loupe').locator('img')
      await expect.poll(() => crop.evaluate((img: HTMLImageElement) => [img.naturalWidth, img.naturalHeight]))
        .toEqual(noodles[0].cut!.size)

      await openSettings(page, name)
      const shape = (id: string) => page.locator(`[data-testid="processing-line-shape-option"][data-shape="${id}"]`)
      await expect(shape('noodle')).toHaveAttribute('aria-pressed', 'true')
      await expect(page.getByTestId('processing-line-shape-note')).toHaveCount(0)
      await shape('box').click()
      await expect(page.getByTestId('processing-line-shape-note')).toBeVisible()
      await saveSettings(page)

      await expect.poll(async () => (await getJob(jobId)).line_shape).toBe('box')
      const boxes = await linesOf(jobId)
      expect(boxes.map((l) => l.polygon)).toEqual(noodles.map((l) => l.polygon))
      expect(boxes.map((l) => l.cut)).toEqual(Array(6).fill(null))
    })

  test('the shape is set for every dataset of a workspace at once', async ({ page }) => {
    const groupName = uniqueName('Noodle workspace')
    const group = await createGroup(groupName)
    const lines = curvedDetector()
    const jobs = [await createJobWithoutLayout(uniqueName('First'), lines, 1),
                  await createJobWithoutLayout(uniqueName('Second'), lines, 1)]
    for (const jobId of jobs) {
      await waitForJobStatus(jobId, 'done')
      await moveJobToGroup(jobId, group.id)
    }
    await page.goto('/')
    await page.locator('section').filter({ hasText: groupName }).getByTestId('group-settings').click()
    await page.getByLabel('Line shape').selectOption({ label: 'Boxes' })
    await page.getByTestId('group-settings-save').click()
    await expect(page.getByTestId('group-settings-changed')).toHaveText('2 datasets changed.')
    for (const jobId of jobs) await expect.poll(async () => (await getJob(jobId)).line_shape).toBe('box')
  })

  test('the Try page starts on noodles and reads the scan again as boxes', async ({ page }) => {
    const lines = curvedDetector()
    await page.goto('/try')
    await page.getByTestId('try-lines-model').selectOption(String(lines))
    await page.getByTestId('try-files').setInputFiles({ name: 'leaf.png', mimeType: 'image/png', buffer: scanPng(600, 800, 41) })
    const corners = () => page.getByTestId('try-line').evaluateAll((all) => all.map((el) => (
      el.getAttribute('points')!.trim().split(/\s+/).length)))
    await expect(page.getByTestId('try-line')).toHaveCount(6)
    expect(await corners()).toEqual(Array(6).fill(26))
    await expect(page.getByTestId('try-api')).toContainText('-F line_shape=noodle')

    await page.getByLabel('Line shape').selectOption({ label: 'Boxes' })
    await expect.poll(corners).toEqual(Array(6).fill(4))
    await expect(page.getByTestId('try-api')).not.toContainText('line_shape')
  })
})
