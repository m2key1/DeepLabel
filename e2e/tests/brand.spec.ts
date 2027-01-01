import type { Page } from '@playwright/test'
import { test, expect } from '../helpers/test'

const REPOSITORY = 'https://github.com/m2key1/DeepLabel'

const nameOperator = (page: Page, operator: object | null, source = REPOSITORY) =>
  page.route('**/api/sign-in/options', (route) => route.fulfill({ json: { sign_up: false, operator, source } }))

test.describe('Scenario: the top bar follows the season', () => {
  for (const [day, season] of [
    ['2026-12-23', 'christmas'], ['2026-12-31', 'new-year'], ['2027-03-28', 'easter'], ['2027-10-31', 'halloween'],
  ]) {
    test(`${day} is ${season}`, async ({ page }) => {
      await page.clock.setFixedTime(new Date(`${day}T12:00:00`))
      await page.goto('/queue')
      const name = page.getByRole('link', { name: 'DeepLabel', exact: true })
      await expect(page.getByTestId('seasonal-scene')).toHaveAttribute('data-season', season)
      await expect(name.getByTestId('seasonal-hat')).toHaveCount(season === 'christmas' ? 1 : 0)
      await name.click()
      await expect(page).toHaveURL(/\/$/)
    })
  }

  test('an ordinary day has none', async ({ page }) => {
    await page.clock.setFixedTime(new Date('2027-06-15T12:00:00'))
    await page.goto('/queue')
    await expect(page.getByRole('link', { name: 'DeepLabel', exact: true })).toBeVisible()
    await expect(page.getByTestId('seasonal-scene')).toHaveCount(0)
  })
})

test.describe('Scenario: a deployment names who runs it', () => {
  test('the footer and the sign-in page say so, with the link and the logo', async ({ page }) => {
    await nameOperator(page, { name: 'DeepEx', url: 'https://deepex.at', logo: '/brand/deepex.svg' })
    for (const address of ['/queue', '/sign-in']) {
      await page.goto(address)
      const operator = page.getByTestId('operator')
      await expect(operator).toHaveText('byDeepEx')
      await expect(operator).toHaveAttribute('href', 'https://deepex.at')
      await expect(operator.getByTestId('operator-logo')).toBeVisible()
    }
    const logo = await page.request.get('/brand/deepex.svg')
    expect([logo.status(), logo.headers()['content-type']]).toEqual([200, 'image/svg+xml'])
  })

  test('without a name nothing is shown', async ({ page }) => {
    await nameOperator(page, null)
    await page.goto('/queue')
    await expect(page.getByTestId('app-version')).toBeVisible()
    await expect(page.getByTestId('operator')).toHaveCount(0)
  })
})

test.describe('Scenario: finding the source of the version one uses', () => {
  test('the sign-in page and the footer link to it, before and after signing in', async ({ page }) => {
    for (const address of ['/sign-in', '/queue']) {
      await page.goto(address)
      await expect(page.getByRole('link', { name: 'Source code' })).toHaveAttribute('href', REPOSITORY)
    }
  })

  test('a changed version links to its own source, and to its own release', async ({ page }) => {
    const own = 'https://git.example.org/our-deeplabel'
    await nameOperator(page, null, own)
    for (const address of ['/sign-in', '/queue']) {
      await page.goto(address)
      await expect(page.getByRole('link', { name: 'Source code' })).toHaveAttribute('href', own)
    }
    const footer = page.getByTestId('app-footer')
    await expect(footer.getByRole('link', { name: 'DeepLabel 0.3.0' })).toHaveAttribute('href', `${own}/releases/tag/v0.3.0`)
    await expect(footer.getByRole('link', { name: 'Documentation' })).toHaveAttribute('href', `${REPOSITORY}/blob/main/docs/FEATURES.md`)
  })
})
