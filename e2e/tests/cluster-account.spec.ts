import type { Page } from '@playwright/test'
import { test, expect } from '../helpers/test'
import {
  backendFetch, identity, listTrainings, markLinesChecked, seedCompletedJob, uniqueName,
} from '../helpers/api'
import { seedSession, useSession } from '../helpers/session'
import { pickDataset, taskSection } from '../helpers/training'

// The stack's cluster cannot be reached, so an open session and its accounts are stood in for;
// the run itself goes to the real backend.
const NO_PROJECT_FOLDERS = { home_free: null, projects: [] as { name: string; free: number }[] }

async function openClusterForm(page: Page, accounts: string[], assigned = '', storage = NO_PROJECT_FOLDERS) {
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
  await page.route('**/api/slurm/storage', (route) => route.fulfill({ json: storage }))
  const runName = uniqueName('Charged run')
  await page.goto('/models')
  await taskSection(page, 'ocr').getByTestId('train-model').click()
  await page.getByLabel('Model name').fill(runName)
  await pickDataset(page, dataset)
  await page.getByRole('radio', { name: 'Cluster (SLURM)' }).check()
  await expect(page.getByTestId('cluster-session')).toContainText('Cluster session active (e2e_hpc)')
  return runName
}

const GB = 1024 ** 3
const PROJECT_FOLDERS = {
  home_free: 9.87 * GB,
  projects: [{ name: 'p_archive', free: 100 * GB }, { name: 'p_letters', free: 80.5 * GB }],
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

test.describe('Scenario: a cluster run is stored in a project folder or the home folder', () => {
  const storedIn = async (runName: string) =>
    ((await listTrainings()).find((t) => t.name === runName) as { storage_project?: string } | undefined)?.storage_project

  const train = async (page: Page) => {
    await next(page).click()
    await page.getByTestId('training-review').getByRole('button', { name: 'Train', exact: true }).click()
  }

  test('the folder of the project it is charged to is suggested and follows the account', async ({ page }) => {
    const runName = await openClusterForm(page, ['admin', 'p_archive', 'p_letters'], 'p_letters', PROJECT_FOLDERS)
    const storage = page.getByLabel('Store the run in')
    await expect(storage).toHaveValue('p_letters')
    await expect(storage.getByRole('option')).toHaveText([
      'Project p_letters - 80 GB free (recommended)', 'Home folder - 9.8 GB free', 'Project p_archive - 100 GB free'])

    await page.getByTestId('train-slurm-account').selectOption('admin')
    await expect(storage).toHaveValue('')
    await page.getByTestId('train-slurm-account').selectOption('p_archive')
    await expect(storage).toHaveValue('p_archive')
    await train(page)
    await expect.poll(() => storedIn(runName)).toBe('p_archive')
  })

  test('the home folder can be picked, and stays picked when the account changes', async ({ page }) => {
    const runName = await openClusterForm(page, ['p_archive', 'p_letters'], 'p_letters', PROJECT_FOLDERS)
    const storage = page.getByLabel('Store the run in')
    await storage.selectOption({ label: 'Home folder - 9.8 GB free' })
    await page.getByTestId('train-slurm-account').selectOption('p_archive')
    await expect(storage).toHaveValue('')
    await train(page)
    await expect.poll(() => storedIn(runName)).toBe('')
  })

  test('nothing is asked where the cluster has no project folders', async ({ page }) => {
    await openClusterForm(page, ['p_letters'], 'p_letters')
    await expect(next(page)).toBeEnabled()
    await expect(page.getByLabel('Project account')).toBeVisible()
    await expect(page.getByLabel('Store the run in')).toHaveCount(0)
  })
})
