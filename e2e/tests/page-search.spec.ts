import { test, expect } from '../helpers/test'
import { backendFetch, jobPageIds, markPageLinesChecked, uniqueName, waitForJobStatus } from '../helpers/api'
import { scanPng } from '../helpers/image'

async function seedNamedPages(name: string, pages: number): Promise<string> {
  const form = new FormData()
  form.append('name', name)
  form.append('line_mode', 'per_crop')
  for (const step of ['run_layout', 'run_lines', 'run_ocr']) form.append(step, 'false')
  // Every scan a different height, so ingest keeps them all.
  for (let i = 1; i <= pages; i++) {
    form.append('files', new Blob([new Uint8Array(scanPng(60, 80 + i))], { type: 'image/png' }), `scan_${i}.png`)
  }
  const { job_id: jobId } = await backendFetch('/api/jobs', { method: 'POST', body: form })
  await waitForJobStatus(jobId, 'done', 120_000)
  return jobId
}

const found = async (jobId: string, query: string) =>
  (await backendFetch(`/api/jobs/${jobId}/page-rows?${query}`)).rows.map((r: { filename: string }) => r.filename)

test.describe('Scenario: finding a page by its name (#255)', () => {
  test('the search narrows the whole dataset, keeps to the filter, and stays in the address', async ({ page }) => {
    test.setTimeout(180_000)
    // More pages than one screenful, so a page found was not among the rows loaded.
    const jobId = await seedNamedPages(uniqueName('Page search'), 210)
    const ids = await jobPageIds(jobId)
    await markPageLinesChecked(ids[203])
    const rows = page.locator('[data-page-row]')
    const box = page.getByRole('searchbox', { name: 'Search page names' })

    await page.goto(`/jobs/${jobId}`)
    await expect(rows).toHaveCount(200)
    await expect(page.locator(`[data-page-row="${ids[203]}"]`)).toHaveCount(0)

    await box.fill('SCAN_20')
    await expect(page.getByTestId('page-search-count')).toHaveText('11 pages found')
    await expect(rows).toHaveCount(11)
    await expect(page).toHaveURL(/[?&]q=SCAN_20/)
    expect(await found(jobId, 'search=SCAN_20')).toEqual(
      ['scan_20.png', ...[0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `scan_20${n}.png`)])

    await page.getByTestId('page-filter-lines-complete').click()
    await expect(rows).toHaveCount(1)
    await expect(page.locator(`[data-page-row="${ids[203]}"]`)).toBeVisible()
    await expect(box).toHaveValue('SCAN_20')

    // The address carries both to somebody else.
    await page.reload()
    await expect(box).toHaveValue('SCAN_20')
    await expect(rows).toHaveCount(1)

    await box.fill('no such page')
    await expect(page.getByTestId('no-pages')).toContainText('No page under Lines complete has \u201cno such page\u201d in its name.')
    await page.getByRole('button', { name: 'Clear search' }).click()
    await expect(box).toHaveValue('')
    await expect(page).toHaveURL(/filter=lines-complete$/)
    await expect(rows).toHaveCount(1)
    await page.getByTestId('page-filter-all').click()
    await expect(rows).toHaveCount(200)
  })
})
