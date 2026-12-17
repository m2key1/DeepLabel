import type { BrowserContext } from '@playwright/test'
import { test, expect } from '../helpers/test'
import {
  createJob, getJob, getReocrPreview, greedyLines, identity, markLinesChecked, patchJob, seedCompletedJob,
  shareJob, uniqueName, waitForJobStatus,
} from '../helpers/api'
import { asSession, seedSession, useSession, userRecord } from '../helpers/session'
import { datasetAction } from '../helpers/dataset'
import { accountControls } from '../helpers/admin'

async function signInAs(context: BrowserContext, role: 'member' | 'admin', username: string) {
  const session = seedSession(role, username)
  await useSession(context, session)
  return session
}

test.describe('Scenario: a capability the admin page offers is one the backend enforces', () => {
  test('granting and revoking "Train locally" in the matrix toggles local training for that person',
    async ({ page }) => {
      const username = `trainer-${Date.now()}`
      const memberSession = seedSession('member', username)
      const targets = async () => (await (await asSession(memberSession, '/api/trainings')).json()).targets
      await expect.poll(targets).toEqual({ local: false, slurm: false })

      await page.goto('/admin')
      const matrixRow = page.getByTestId('user-row').filter({ has: page.getByText(username) })
      const cell = matrixRow.locator('[data-testid="permission-cell"][data-cap="train.local"]')
      await expect(cell).not.toBeChecked()
      await cell.click()
      await expect(cell).toBeChecked()
      await expect.poll(async () => (await userRecord(page, username)).capabilities).toEqual(['invite', 'train.local'])
      await expect.poll(targets).toEqual({ local: true, slurm: false })

      // Taking it away removes the target again.
      await cell.click()
      await expect(cell).not.toBeChecked()
      await expect.poll(async () => (await userRecord(page, username)).capabilities).toEqual(['invite'])
      await expect.poll(targets).toEqual({ local: false, slurm: false })

      await page.reload()
      const userRow = page.getByTestId('user-row').filter({ hasText: username })
      await expect(userRow.locator('[data-testid="permission-cell"][data-cap="train.local"]')).not.toBeChecked()
    })

  test('changing role and granting a capability are both recorded in the account history',
    async ({ page }) => {
      const username = `member-${Date.now()}`
      seedSession('admin', username)

      await page.goto('/admin')
      const matrixRow = page.getByTestId('user-row').filter({ has: page.getByText(username) })
      await (await accountControls(page, username)).getByTestId('role-select').selectOption('member')
      await expect.poll(async () => (await userRecord(page, username)).role).toBe('member')

      const cell = matrixRow.locator('[data-testid="permission-cell"][data-cap="models.manage"]')
      await expect(cell).toBeEnabled()
      await expect(cell).not.toBeChecked()

      await cell.click()
      await expect(cell).toBeChecked()
      await expect.poll(async () => (await userRecord(page, username)).permissions)
        .toEqual({ 'models.manage': true })

      const audit = page.getByTestId('user-detail').getByTestId('user-audit').getByRole('listitem')
      await expect(audit).toHaveCount(2)
      await expect(audit.nth(0)).toHaveText(new RegExp(`^granted "Models" to ${username}by dev`))
      await expect(audit.nth(1)).toHaveText(/^role: admin → member/)
    })

  test('revoking "Invite people" on a member stops them from issuing invitations', async ({ page }) => {
    const username = `inviter-${Date.now()}`
    const memberSession = seedSession('member', username)
    await expect.poll(async () => (await userRecord(page, username)).capabilities).toEqual(['invite'])

    await page.goto('/admin')
    const matrixRow = page.getByTestId('user-row').filter({ has: page.getByText(username) })
    const inviteCell = matrixRow.locator('[data-testid="permission-cell"][data-cap="invite"]')
    await expect(inviteCell).toBeChecked()
    await inviteCell.click()
    await expect(inviteCell).not.toBeChecked()
    await expect.poll(async () => (await userRecord(page, username)).capabilities).toEqual([])
    const record = await userRecord(page, username)
    expect(record.role).toBe('member')
    expect(record.permissions).toEqual({ invite: false })

    const refused = await asSession(memberSession, '/api/users/invitations', {
      method: 'POST', body: JSON.stringify({ email: `blocked-${Date.now()}@example.test` }),
    })
    expect(refused.status).toBe(403)
  })
})

test.describe('Scenario: a Manager re-runs a dataset', () => {
  test('the careful re-read of their own dataset re-reads the unchecked lines',
    async ({ page }) => {
      const username = `rerunner-${Date.now()}`
      await signInAs(page.context(), 'member', username)
      const jobId = await createJob(uniqueName('Member re-run'), 1, undefined, identity(username, 'member'))
      await waitForJobStatus(jobId, 'done')
      // Decoding greedily from here on, so the lines this re-run reads are tellable apart
      // from the ones the original beam run wrote.
      await patchJob(jobId, { ocr_decode: 'greedy' })
      await markLinesChecked(jobId, 1)

      await page.goto(`/jobs/${jobId}`)
      await datasetAction(page, 'rerun-open')
      await page.locator('[data-testid="rerun-phase"][data-phase="ocr"]').check()
      // The careful answer is the default: checked lines are left as they are.
      await expect(page.locator('[data-testid="rerun-choice"][data-keep="true"]')).toBeChecked()
      const answer = page.waitForResponse((r) => r.url().endsWith(`/api/jobs/${jobId}/rerun`))
      await page.getByTestId('rerun-confirm').click()
      expect((await answer).status()).toBe(200)

      // Backend oracle: the stub cuts six lines on a page; the five nobody checked were
      // read again, greedily, and the checked one was left as it was.
      await expect.poll(async () => greedyLines(jobId)).toBe(5)
      await waitForJobStatus(jobId, 'done')
      expect((await getReocrPreview(jobId)).checked).toBe(1)
    })

  test('an Editor given a dataset may run models, but discarding checked lines stays Manager-only', async ({ page }) => {
    const username = `given-${Date.now()}`
    const name = uniqueName('Given re-run')
    const jobId = await seedCompletedJob(name, 1)
    await shareJob(jobId, [username], { [username]: 'editor' })

    // Its admin creator is offered the Run menu, so the locator below is sound.
    await page.goto(`/jobs/${jobId}`)
    await expect(page.getByTestId('dataset-run')).toBeVisible()

    const session = await signInAs(page.context(), 'member', username)
    await page.goto(`/jobs/${jobId}`)
    // The dataset is open to them and running models is offered, but discarding checked lines stays Manager-only.
    await expect(page.getByRole('heading', { name })).toBeVisible()
    await expect(page.getByTestId('dataset-run')).toBeVisible()

    // Check one line first so discarding checked lines is tested against a real checked line.
    const pageIds = await (await asSession(session, `/api/jobs/${jobId}`)).json()
    const firstPageId = pageIds.pages[0].id
    const detail = await (await asSession(session, `/api/jobs/${jobId}/pages/${firstPageId}`)).json()
    const firstLineId = detail.elements[0].lines[0].id
    expect((await asSession(session, `/api/lines/${firstLineId}`, {
      method: 'PATCH', body: JSON.stringify({ checked: true }),
    })).status).toBe(200)

    const refused = await asSession(session, `/api/jobs/${jobId}/rerun`, {
      method: 'POST', body: JSON.stringify({ from_phase: 'ocr', keep_checked: false }),
    })
    expect(refused.status).toBe(403)
    expect((await refused.json()).detail).toBe(`only a Manager may discard checked lines on ${name}`)
    const group = await asSession(session, '/api/bulk/rerun', {
      method: 'POST', body: JSON.stringify({ job_ids: [jobId], from_phase: 'ocr', keep_checked: false }),
    })
    expect(group.status).toBe(403)
    // Backend oracle: nothing was queued, and every unchecked line still has its text.
    expect((await getJob(jobId)).status).toBe('done')
    expect((await getReocrPreview(jobId)).unchecked).toBe(5)
  })
})
