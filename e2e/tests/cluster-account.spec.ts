import type { Page } from '@playwright/test'
import { test, expect } from '../helpers/test'
import {
  backendFetch, identity, listTrainings, markLinesChecked, seedCompletedJob, uniqueName,
} from '../helpers/api'
import { seedSession, useSession } from '../helpers/session'
import { pickDataset, taskSection } from '../helpers/training'

// The stack's cluster cannot be reached, so an open session and its accounts are stood in for;
// the run itself goes to the real backend.
async function openClusterForm(page: Page, accounts: string[], assigned = '') {
  const username = `cluster-${Date.now()}-${Math.floor(Math.random() * 1e6)}`
  await useSession(page.context(), seedSession('admin', username))
  const dataset = uniqueName('Charged set')
  const jobId = await seedCompletedJob(dataset, 1, undefined, identity(username, 'admin'))
  await markLinesChecked(jobId, 1)
  await backendFetch('/api/slurm/settings', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', ...identity(username, 'admin') },
    body: JSON.stringify({ cluster_user: 'e2e_hpc' }),
  })
  await page.route('**/api/slurm/session', (route) => route.fulfill({
    json: { enabled: true, connected: true, configured: true, cluster_user: 'e2e_hpc' },
  }))
  await page.route('**/api/slurm/accounts', (route) => route.fulfill({ json: { accounts, assigned } }))
  const runName = uniqueName('Charged run')
  await page.goto('/models')
  await taskSection(page, 'ocr').getByTestId('train-model').click()
  await page.getByLabel('Model name').fill(runName)
  await pickDataset(page, dataset)
  await page.getByRole('radio', { name: 'Cluster (SLURM)' }).check()
  await expect(page.getByTestId('cluster-session')).toContainText('Cluster session active (e2e_hpc)')
  return runName
}

const next = (page: Page) => page.getByRole('button', { name: 'Next', exact: true })

async function chargedTo(runName: string) {
  const run = (await listTrainings()).find((t) => t.name === runName) as
    { cluster_user?: string; slurm_account?: string } | undefined
  return [run?.cluster_user, run?.slurm_account]
}

test.describe('Scenario: a cluster run names the project it is charged to', () => {
  test('with several projects one has to be picked before the run can go on', async ({ page }) => {
    const runName = await openClusterForm(page, ['p_archive', 'p_letters'])
    const account = page.getByTestId('train-slurm-account')
    await expect(account).toHaveValue('')
    await expect(account.getByRole('option')).toHaveText(['Choose a project account', 'p_archive', 'p_letters'])
    await expect(next(page)).toBeDisabled()

    await account.selectOption('p_letters')
    await expect(next(page)).toBeEnabled()
    await next(page).click()
    await page.getByTestId('training-review').getByRole('button', { name: 'Train', exact: true }).click()
    await expect.poll(() => chargedTo(runName)).toEqual(['e2e_hpc', 'p_letters'])
  })

  test('the project an admin assigned is preselected', async ({ page }) => {
    await openClusterForm(page, ['p_archive', 'p_letters'], 'p_letters')
    await expect(page.getByTestId('train-slurm-account')).toHaveValue('p_letters')
    await expect(next(page)).toBeEnabled()
  })

  test('a project can be typed when the cluster lists none', async ({ page }) => {
    await openClusterForm(page, [])
    const account = page.getByTestId('train-slurm-account')
    await expect(account).toHaveValue('')
    await expect(next(page)).toBeDisabled()
    await account.fill('p_typed')
    await expect(next(page)).toBeEnabled()
  })
})
