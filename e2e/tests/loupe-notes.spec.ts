import { test, expect } from '../helpers/test'
import { jobPageIds, pageLines, seedCompletedJob, uniqueName } from '../helpers/api'
import { LANDSCAPE, center, clickAt, enterEditMode, openViewer } from '../helpers/viewer'

// WCAG AA for text this small.
const READABLE = 4.5

for (const theme of ['light', 'dark']) {
  test(`the loupe's notes are readable over any scan in ${theme} mode`, async ({ page }) => {
    await page.addInitScript((t) => localStorage.setItem('deeplabel.theme', t), theme)
    const jobId = await seedCompletedJob(uniqueName('Loupe notes'), 1, LANDSCAPE)
    const [pageId] = await jobPageIds(jobId)
    await openViewer(page, jobId, pageId)
    await enterEditMode(page)
    await clickAt(page, center((await pageLines(jobId, pageId))[5].polygon))

    const note = page.getByTestId('loupe-complaints').getByText('upscaled 2.3x', { exact: true })
    await expect(note).toBeVisible()
    await expect(page.locator('html')).toHaveClass(theme === 'dark' ? /\bdark\b/ : /^(?!.*\bdark\b)/)

    // A scan can be any colour, so the note is judged over the two extremes.
    const [overWhite, overBlack] = await note.evaluate((el) => {
      const { color, backgroundColor } = getComputedStyle(el)
      const canvas = document.createElement('canvas').getContext('2d')!
      const luminance = (...layers: string[]) => {
        for (const layer of layers) {
          canvas.fillStyle = layer
          canvas.fillRect(0, 0, 1, 1)
        }
        const [r, g, b] = [...canvas.getImageData(0, 0, 1, 1).data].map((v) =>
          v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)
        return 0.2126 * r + 0.7152 * g + 0.0722 * b
      }
      return ['white', 'black'].map((scan) => {
        const [text, ground] = [luminance(scan, backgroundColor, color), luminance(scan, backgroundColor)]
        return (Math.max(text, ground) + 0.05) / (Math.min(text, ground) + 0.05)
      })
    })
    expect(overWhite).toBeGreaterThanOrEqual(READABLE)
    expect(overBlack).toBeGreaterThanOrEqual(READABLE)

    // The look of the buttons beside it, outlined in the note's own colour.
    const background = await page.getByTestId('line-rotate-cw')
      .evaluate((el) => getComputedStyle(el).backgroundColor)
    await expect(note).toHaveCSS('background-color', background)
    await expect(note).toHaveCSS('border-top-width', '1px')
  })
}
