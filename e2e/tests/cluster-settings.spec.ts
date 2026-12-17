import { test, expect } from '../helpers/test'
import { backendFetch, identity } from '../helpers/api'

const DEV = identity('dev', 'admin')

test.describe('Scenario: per-person cluster SSH key and login (#10)', () => {
  test('a user with cluster access generates their own ed25519 key and saves their cluster username', async ({ page }) => {
    await page.goto('/settings?section=cluster')
    await expect(page.getByTestId('cluster-settings')).toBeVisible()

    await page.getByTestId('cluster-generate-key').click()
    await expect(page.getByTestId('cluster-public-key')).toContainText('ssh-ed25519 ')
    const pub = (await page.getByTestId('cluster-public-key').textContent())?.trim()

    await page.getByTestId('cluster-username').fill('dev_hpc')
    await page.getByTestId('cluster-username-save').click()
    await expect(page.getByTestId('cluster-settings-notice')).toContainText('Cluster username saved')

    // Reloading keeps both the generated key and the cluster username.
    await page.reload()
    await expect(page.getByTestId('cluster-username')).toHaveValue('dev_hpc')
    await expect(page.getByTestId('cluster-public-key')).toHaveText(pub!)

    const settings = await backendFetch('/api/slurm/settings', { headers: DEV })
    expect(settings.cluster_user).toBe('dev_hpc')
    expect(settings.public_key).toBe(pub)
  })
})
