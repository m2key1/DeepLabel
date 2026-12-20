import { test, expect } from '../helpers/test'
import {
  backendFetch, createGroup, createJobWithoutLayout, getJob, importStubModel, importUnservedModel, jobPageIds,
  listRegistryModels, moveJobToGroup, pageLines, patchJob, seedCompletedJob, uniqueName, waitForJobStatus,
} from '../helpers/api'

/** A run that failed or was cancelled is queued again as it stands, and finishes the pages it
 *  had not got to. Before this, the only ways back were re-runs, which discard (#188). */

async function failedAtLines(name: string): Promise<string> {
  const jobId = await createJobWithoutLayout(name, importUnservedModel('lines', uniqueName('Unserved lines')), 2)
  await waitForJobStatus(jobId, 'error', 60_000)
  return jobId
}

async function servedLinesModel(): Promise<number> {
  return (await listRegistryModels()).find((m) => m.task === 'lines' && m.is_default)!.id
}

async function pageStatuses(jobId: string): Promise<string[]> {
  return (await getJob(jobId)).pages.map((p: { status: string }) => p.status)
}

/** Lines per page once read: on a whole page the stub cuts three lines in each of its two
 *  fixed boxes. */
async function linesPerPage(jobId: string): Promise<number[]> {
  const counts = []
  for (const pageId of await jobPageIds(jobId)) counts.push((await pageLines(jobId, pageId)).length)
  return counts
}

test.describe('Scenario: a run that stopped is taken up again', () => {
  test('a failed dataset is tried again once the cause is fixed, and finishes its pages', async ({ page }) => {
    const jobId = await failedAtLines(uniqueName('Try again'))
    expect(await pageStatuses(jobId)).toEqual(['layout_done', 'layout_done'])

    await page.goto(`/jobs/${jobId}`)
    const tryAgain = page.getByTestId('resume-job')
    await expect(tryAgain).toHaveText('Try again')
    // The reason no longer sends people to Run, whose re-runs discard.
    await page.getByTestId('phase-error-open').click()
    await expect(page.getByTestId('phase-error'))
      .toContainText('Fix the cause, then Try again: the run picks up where it stopped and discards nothing.')

    await patchJob(jobId, { model_lines_id: await servedLinesModel() })
    await tryAgain.click()

    await expect.poll(() => pageStatuses(jobId), { timeout: 60_000 }).toEqual(['done', 'done'])
    expect(await linesPerPage(jobId)).toEqual([6, 6])
    await expect(page.getByTestId('phase-strip')).toHaveAttribute('data-status', 'done')
    await expect(tryAgain).toHaveCount(0)
  })

  test('a cancelled dataset continues where it was stopped', async ({ page }) => {
    // The slow stub takes 15 s a request, so the dataset is still detecting lines when it is
    // cancelled and has most of its pages left when it continues with the same model.
    test.setTimeout(180_000)
    const slowLines = importStubModel('lines', uniqueName('Slow lines'), 'stub-slow')
    const jobId = await createJobWithoutLayout(uniqueName('Continue'), slowLines, 2)
    await expect.poll(async () => (await getJob(jobId)).status, { timeout: 30_000 }).toBe('running')
    await backendFetch(`/api/jobs/${jobId}/cancel`, { method: 'POST' })
    await waitForJobStatus(jobId, 'cancelled', 60_000)

    await page.goto(`/jobs/${jobId}`)
    await expect(page.getByTestId('resume-job')).toHaveText('Continue')
    await page.getByTestId('resume-job').click()

    await expect.poll(() => pageStatuses(jobId), { timeout: 120_000 }).toEqual(['done', 'done'])
    expect(await linesPerPage(jobId)).toEqual([6, 6])
  })

  test('a group tries its failed datasets again and names the ones it leaves alone', async ({ page }) => {
    const groupName = uniqueName('Try group')
    const group = await createGroup(groupName)
    const failed = await failedAtLines(uniqueName('Group failed'))
    const finishedName = uniqueName('Group finished')
    const finished = await seedCompletedJob(finishedName, 1)
    for (const jobId of [failed, finished]) await moveJobToGroup(jobId, group.id)
    await patchJob(failed, { model_lines_id: await servedLinesModel() })

    await page.goto('/')
    const section = page.locator('section').filter({ hasText: groupName })
    await section.getByTestId('group-run').click()
    await page.getByRole('button', { name: 'Try again…' }).click()

    const dialog = page.getByTestId('bulk-preview')
    await expect(dialog.getByTestId('preview-datasets')).toHaveText('1')
    await expect(dialog.getByTestId('preview-blocked')).toHaveText(
      `1 will be left alone - the dataset has neither failed nor been cancelled: ${finishedName}.`)
    await expect(dialog).toContainText('Each picks up where it stopped; nothing is discarded.')

    const answer = page.waitForResponse((r) => r.url().endsWith('/api/bulk/resume'))
    await page.getByRole('button', { name: 'Try again', exact: true }).click()
    const outcome = await (await answer).json()
    expect({ changed: outcome.changed.map((j: { id: string }) => j.id),
             skipped: outcome.skipped.map((j: { id: string }) => j.id) })
      .toEqual({ changed: [failed], skipped: [finished] })

    await expect.poll(() => pageStatuses(failed), { timeout: 60_000 }).toEqual(['done', 'done'])
    expect(await linesPerPage(failed)).toEqual([6, 6])
  })
})
