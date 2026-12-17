import { test, expect } from '../helpers/test'
import {
  BACKEND, jobPageIds, listJobs, pageLines, seedCompletedJob, shareJob, uniqueName,
} from '../helpers/api'
import { accountControls } from '../helpers/admin'
import { seedSession, useSession, userRecord } from '../helpers/session'
import { LANDSCAPE, openViewer } from '../helpers/viewer'

const asPerson = (username: string, role = 'member') =>
  ({ 'X-Frontend-Secret': 'e2e-secret', 'X-Auth-User': username, 'X-Auth-Role': role, 'Content-Type': 'application/json' })

const lineRow = (page: import('@playwright/test').Page, text: string) =>
  page.getByTestId('line-row').filter({ hasText: text })

test.describe('Scenario: per-dataset roles (Viewer, Editor, Manager) and global Admin/Member', () => {
  test('a Viewer sees read-only UI and is refused writes; an Editor edits and checks lines', async ({ page }) => {
    const name = uniqueName('RoleCheck')
    const jobId = await seedCompletedJob(name, 1, LANDSCAPE)
    const [pageId] = await jobPageIds(jobId)
    const stamp = Date.now()
    const viewer = `viewer-${stamp}`
    const editor = `editor-${stamp}`
    await shareJob(jobId, [viewer, editor], { [viewer]: 'viewer', [editor]: 'editor' })

    // Viewer sees read-only dataset & viewer
    await useSession(page.context(), seedSession('member', viewer))
    await page.goto(`/jobs/${jobId}`)
    await expect(page.getByRole('button', { name: 'Add pages' })).toHaveCount(0)
    await expect(page.getByTestId('dataset-run')).toHaveCount(0)

    const refused = await fetch(`${BACKEND}/api/lines/${(await pageLines(jobId, pageId))[0].id}`, {
      method: 'PATCH', headers: asPerson(viewer), body: JSON.stringify({ checked: true }),
    })
    expect(refused.status).toBe(403)
    expect((await pageLines(jobId, pageId)).filter((l) => l.checked)).toHaveLength(0)

    // Editor can run models, add pages, check lines, and mark complete — but not assign pages or delete
    await useSession(page.context(), seedSession('member', editor))
    await page.goto(`/jobs/${jobId}`)
    await expect(page.getByRole('button', { name: 'Add pages' })).toBeVisible()
    await expect(page.getByTestId('dataset-run')).toBeVisible()
    await expect(page.getByTestId('job-complete')).toBeVisible()
    await page.getByTestId('dataset-more').click()
    await expect(page.getByTestId('assign-pages')).toHaveCount(0)

    await openViewer(page, jobId, pageId)
    await lineRow(page, 'Sample Header line 2').getByTitle('Checked').click()
    await expect.poll(async () =>
      (await pageLines(jobId, pageId)).filter((l) => l.checked).map((l) => l.text),
    ).toEqual(['Sample Header line 2'])
  })

  test('a dataset co-Manager deletes a dataset someone else created', async ({ page }) => {
    const name = uniqueName('Managed')
    const jobId = await seedCompletedJob(name, 1, LANDSCAPE)
    const manager = `manager-${Date.now()}`
    await shareJob(jobId, [manager], { [manager]: 'manager' })
    await useSession(page.context(), seedSession('member', manager))

    await page.goto('/')
    const card = page.getByTestId('job-card').filter({ hasText: name })
    await card.getByTestId('job-menu').click()
    page.once('dialog', (dialog) => dialog.accept())
    await card.getByRole('button', { name: 'Delete' }).click()
    await expect.poll(async () => (await listJobs()).some((j: { id: string }) => j.id === jobId)).toBe(false)
    await expect(page.getByTestId('job-card').filter({ hasText: name })).toHaveCount(0)
  })

  test('the Admin page offers the two global roles (Admin and Member) and the invite capability', async ({ page }) => {
    const username = `role-${Date.now()}`
    seedSession('member', username)

    await page.goto('/admin')
    const role = (await accountControls(page, username)).getByTestId('role-select')
    await expect(role).toHaveValue('member')
    await expect(role.locator('option')).toHaveText(['Admin', 'Member'])
    await role.selectOption('admin')
    await expect.poll(async () => (await userRecord(page, username)).role).toBe('admin')
    await role.selectOption('member')
    await expect.poll(async () => (await userRecord(page, username)).role).toBe('member')
    await expect(page.getByTestId('role-row').filter({ hasText: 'Members' })).toBeVisible()
    // Member has invite capability enabled by default
    const inviteCell = page.locator(`[data-testid="user-row"][data-user="${username}"] [data-testid="permission-cell"][data-cap="invite"]`)
    await expect(inviteCell).toBeChecked()
  })
})
