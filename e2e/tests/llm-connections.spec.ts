import { test, expect } from '../helpers/test'
import {
  BACKEND, LLM_BASE_URL, backendFetch, identity, llmSettings, llmStubModels, seedDistinctPagesJob,
  seedLlmConnection, shareJob, uniqueName,
} from '../helpers/api'
import { llmReadStatus } from '../helpers/llm'
import { seedSession, useSession } from '../helpers/session'

// Connections are personal, and the dev bypass logs the browser in as this account -
// so the backend oracle has to ask as the same person the UI saved as.
const DEV = identity('dev', 'admin')

const KEY = 'sk-e2e-provider-9911'

const connectionCard = (page: import('@playwright/test').Page, name: string) =>
  page.locator(`[data-testid="llm-connection"][data-name="${name}"]`)

/** Opens a connection's menu of rarer actions, and its item when one is named. */
async function connectionMenu(card: import('@playwright/test').Locator, item?: string) {
  await card.getByTestId('llm-connection-menu').click()
  if (item) await card.getByTestId(item).click()
}

const visibility = (card: import('@playwright/test').Locator) =>
  card.getByTestId('llm-connection-head').getByTestId('llm-visibility')

test.describe('Scenario: registering language models for pre-annotation', () => {
  test('an endpoint is registered with its models, and the key never comes back', async ({ page }) => {
    const name = uniqueName('Stub provider')

    await page.goto('/settings?section=llm')
    await page.getByTestId('llm-add-connection').click()
    await page.getByTestId('llm-name').fill(name)
    await page.getByTestId('llm-base-url').fill('https://api.example.com/v1')
    await page.getByTestId('llm-api-key').fill(KEY)
    // A key is only safe on its way to an https address (#251).
    await expect(page.getByTestId('llm-key-in-the-open')).toHaveCount(0)
    await page.getByTestId('llm-base-url').fill(LLM_BASE_URL)
    await expect(page.getByTestId('llm-key-in-the-open')).toContainText('the key is sent unencrypted')
    await page.getByTestId('llm-save').click()
    await expect(page.getByRole('dialog')).toHaveCount(0)

    const card = connectionCard(page, name)
    await expect(card).toBeVisible()
    // Only the last characters of the key are ever shown - enough to tell two apart.
    await expect(card.getByTestId('llm-key-state')).toHaveText('Key ends in 9911')
    await expect(card.getByTestId('llm-key-in-the-open')).toHaveText('Key is sent unencrypted')

    // Adding tests it at once: the address and the key work.
    const offered = await llmStubModels()
    await expect(card.getByTestId('llm-test-ok')).toHaveText(`Connected, ${offered.length} models offered`)

    // The endpoint is asked what it serves, so the model id is picked rather than typed.
    await card.getByTestId('llm-add-model').click()
    await expect(card.getByTestId('llm-offered-count')).toContainText(`${offered.length} models offered`)
    await expect(card.getByTestId('llm-offered').locator('option')).toHaveCount(offered.length)
    await expect(card.getByTestId('llm-offered').locator('option').first())
      .toHaveAttribute('value', offered[0])

    await card.getByTestId('llm-model-id').fill('stub-perfect')
    await card.getByTestId('llm-model-label').fill('Careful reader')
    await card.getByTestId('llm-save').click()
    const added = card.locator('[data-testid="llm-model"][data-label="Careful reader"]')
    await expect(added.getByTestId('llm-model-size-shown')).toHaveText('Standard 1600 px')

    // Backend oracle: the row is exactly what was entered, and the key is not in it.
    const saved = (await llmSettings(DEV)).connections.find((c) => c.name === name)!
    expect(saved).toMatchObject({
      owner: 'dev', base_url: LLM_BASE_URL, has_key: true, key_hint: '9911',
      shared: false, editable: true,
    })
    expect(Object.keys(saved)).not.toContain('api_key')
    expect(saved.models).toHaveLength(1)
    expect(saved.models[0]).toMatchObject({
      model: 'stub-perfect', label: 'Careful reader', max_image_edge: 1600,
      temperature: 0, enabled: true,
    })
    // No wording of its own, so it follows whoever runs it - which is the shipped prompt
    // here, the one thing keeping a model from modernising the text.
    expect(saved.models[0].prompt).toBe('')
    const mine = await backendFetch('/api/llm/prompt', { headers: DEV })
    expect(mine.prompt).toBe('')
    expect(mine.default).toContain('Never modernise')
    expect(mine.default).toContain('Never expand them')
  })

  test('image size and token ceiling are the per-model knobs, and both persist', async ({ page }) => {
    const name = uniqueName('Tunable provider')
    await seedLlmConnection(name, ['stub-perfect'], DEV)

    await page.goto('/settings?section=llm')
    const card = connectionCard(page, name)
    const row = card.locator(`[data-testid="llm-model"][data-label="${name} stub-perfect"]`)
    await row.getByTestId('llm-model-edit').click()
    await expect(row.getByRole('radio', { name: 'Standard 1600 px' })).toBeChecked()
    await row.getByRole('radio', { name: 'Very large 4000 px' }).check()
    await row.getByTestId('llm-save').click()
    await expect(row.getByTestId('llm-model-size-shown')).toHaveText('Very large 4000 px')
    await expect.poll(async () =>
      (await llmSettings(DEV)).connections.find((c) => c.name === name)!.models[0].max_image_edge,
    ).toBe(4000)

    // Any other size is typed.
    await row.getByTestId('llm-model-edit').click()
    await expect(row.getByRole('radio', { name: 'Very large 4000 px' })).toBeChecked()
    await row.getByRole('radio', { name: 'Custom 256 to 6000' }).check()
    await row.getByTestId('llm-model-edge').fill('2400')
    await row.getByTestId('llm-model-tokens').fill('4096')
    await row.getByTestId('llm-save').click()
    await expect(row.getByTestId('llm-model-size-shown')).toHaveText('Custom 2400 px')

    await expect.poll(async () => {
      const saved = (await llmSettings(DEV)).connections.find((c) => c.name === name)!
      return saved.models[0]
    }).toMatchObject({
      max_image_edge: 2400,
      max_tokens: 4096,
    })

    // Disabling keeps the model but takes it out of what a dataset can be read with.
    const inUse = row.getByRole('switch')
    await expect(inUse).toHaveAttribute('aria-checked', 'true')
    await inUse.click()
    await expect(inUse).toHaveAttribute('aria-checked', 'false')
    await expect(row).toHaveAttribute('data-enabled', 'false')
    await expect.poll(async () =>
      (await llmSettings(DEV)).connections.find((c) => c.name === name)!.models[0].enabled,
    ).toBe(false)

    // Removing asks first, and Cancel changes nothing.
    await row.getByTestId('llm-model-menu').click()
    await row.getByTestId('llm-model-delete').click()
    await expect(page.getByTestId('confirm-text')).toHaveText('Datasets set to be read with it stop using it.')
    await page.getByRole('button', { name: 'Cancel' }).click()
    await expect(row).toBeVisible()
    await row.getByTestId('llm-model-menu').click()
    await row.getByTestId('llm-model-delete').click()
    await page.getByTestId('confirm-action').click()
    await expect(row).toHaveCount(0)
    await expect.poll(async () =>
      (await llmSettings(DEV)).connections.find((c) => c.name === name)!.models,
    ).toEqual([])
  })

  test('the key and the connection are deleted from its menu, each after asking', async ({ page }) => {
    const name = uniqueName('Short-lived')
    await seedLlmConnection(name, ['stub-perfect'], DEV, KEY)
    const saved = async () => (await llmSettings(DEV)).connections.find((c) => c.name === name)

    await page.goto('/settings?section=llm')
    const card = connectionCard(page, name)
    await expect(card.getByTestId('llm-key-state')).toHaveText('Key ends in 9911')
    await connectionMenu(card, 'llm-clear-key')
    await page.getByTestId('confirm-action').click()
    await expect(card.getByTestId('llm-key-state')).toHaveText('No key')
    await expect.poll(async () => (await saved())?.has_key).toBe(false)

    await connectionMenu(card, 'llm-delete')
    await expect(page.getByTestId('confirm-text')).toHaveText('Its key and its models are deleted with it.')
    await page.getByTestId('confirm-action').click()
    await expect(card).toHaveCount(0)
    await expect.poll(saved).toBeUndefined()
  })

  test('someone without connections is told what one is for', async ({ page }) => {
    await useSession(page.context(), seedSession('manager', `newcomer-${Date.now()}`))
    await page.route('**/api/llm/connections', async (route) => {
      const answer = await route.fetch()
      await route.fulfill({ response: answer, json: { ...await answer.json(), connections: [] } })
    })
    await page.goto('/settings?section=llm')
    const section = page.getByTestId('llm-connections')
    await expect(section.getByTestId('empty-state')).toContainText('No connections yet.')
    // Whose key pays, which used to be told wrongly for a published connection (#251).
    await expect(section).toContainText('billed to the connection\'s key, so to its owner once it is published')
    await section.getByTestId('empty-state').getByTestId('llm-add-connection').click()
    await expect(page.getByRole('dialog', { name: 'Add connection' })).toBeVisible()
  })

  test('a secret that is too short is named to admins, and no key can be entered', async ({ page }) => {
    let short = false
    await page.route('**/api/llm/connections', async (route) => {
      const answer = await route.fetch()
      const listing = await answer.json()
      await route.fulfill({
        response: answer,
        json: short ? { ...listing, secret_configured: false, secret_too_short: true } : listing,
      })
    })
    await page.goto('/settings?section=llm')
    await page.getByTestId('llm-add-connection').first().click()
    await expect(page.getByTestId('llm-api-key')).toBeEnabled()
    await expect(page.getByTestId('llm-short-secret')).toHaveCount(0)

    short = true
    await page.reload()
    await expect(page.getByTestId('llm-short-secret')).toContainText('shorter than 32 characters')
    await page.getByTestId('llm-add-connection').first().click()
    await expect(page.getByTestId('llm-api-key')).toBeDisabled()
    await expect(page.getByTestId('llm-no-secret')).toContainText('too short to store keys safely')
  })

  test('a connection is invisible to a colleague until an admin publishes it', async ({ page }) => {
    const privateName = uniqueName('Private endpoint')
    const publishedName = uniqueName('House endpoint')
    await seedLlmConnection(privateName, ['stub-perfect'], DEV)
    const published = await seedLlmConnection(publishedName, ['stub-typo'], DEV)

    await page.goto('/settings?section=llm')
    // Both are the admin's own, so both are editable here - the presence side of the
    // absence assertions below.
    await expect(connectionCard(page, privateName).getByTestId('llm-add-model')).toBeVisible()
    await expect(connectionCard(page, publishedName).getByTestId('llm-add-model')).toBeVisible()
    await expect(visibility(connectionCard(page, publishedName))).toHaveText('Private')

    // Publishing is the admin's to do, and says so - the presence side of the member's
    // missing control below.
    await connectionMenu(connectionCard(page, publishedName))
    const publish = connectionCard(page, publishedName).getByTestId('llm-publish')
    await expect(publish).toHaveAccessibleName('Publish to everyone')
    await expect(publish).toHaveAccessibleDescription(
      'Admins only. Everyone can read with it, billed to your key. You see who reads how much and can set a limit.')
    await publish.click()
    await expect(connectionCard(page, publishedName)).toHaveAttribute('data-shared', 'true')
    await expect(visibility(connectionCard(page, publishedName))).toHaveText('Public')
    await expect(visibility(connectionCard(page, privateName))).toHaveText('Private')
    await connectionMenu(connectionCard(page, publishedName))
    await expect(publish).toHaveAccessibleName('Make private')
    await expect.poll(async () =>
      (await llmSettings(DEV)).connections.find((c) => c.name === publishedName)!.shared,
    ).toBe(true)

    const colleague = `member-${Date.now()}`
    const theirOwnName = uniqueName('Their endpoint')
    await seedLlmConnection(theirOwnName, ['stub-perfect'], identity(colleague, 'manager'))
    await useSession(page.context(), seedSession('manager', colleague))
    await page.goto('/settings?section=llm')

    // The published one is there, read-only; the private one does not exist for them.
    const house = connectionCard(page, publishedName)
    await expect(house).toBeVisible()
    await expect(visibility(house)).toHaveText('Public')
    await expect(house.getByTestId('llm-owner')).toHaveText('published by dev')
    await expect(house.getByTestId('llm-model')).toHaveCount(1)
    await expect(house.getByTestId('llm-model-edit')).toHaveCount(0)
    await expect(house.getByTestId('llm-add-model')).toHaveCount(0)
    await expect(house.getByTestId('llm-connection-menu')).toHaveCount(0)
    await expect(connectionCard(page, privateName)).toHaveCount(0)

    // Their own is theirs to edit but not to publish: only an admin makes one public.
    const own = connectionCard(page, theirOwnName)
    await expect(visibility(own)).toHaveText('Private')
    await expect(own.getByTestId('llm-model-edit')).toBeVisible()
    await expect(own.getByTestId('llm-add-model')).toBeVisible()
    await connectionMenu(own)
    await expect(own.getByTestId('llm-edit')).toBeVisible()
    await expect(own.getByTestId('llm-publish')).toHaveCount(0)

    // The backend agrees, and refuses the write the UI never offers.
    // Published connections are instance-wide, so this asks about these two by name
    // rather than about the whole list.
    const theirs = (await llmSettings(identity(colleague, 'manager'))).connections
    expect(theirs.map((c) => c.name)).toContain(publishedName)
    expect(theirs.map((c) => c.name)).not.toContain(privateName)
    expect(theirs.find((c) => c.name === publishedName)!.editable).toBe(false)

    const refused = await fetch(`${BACKEND}/api/llm/connections/${published.id}`, {
      method: 'PATCH',
      headers: {
        'X-Frontend-Secret': 'e2e-secret',
        'Content-Type': 'application/json',
        ...identity(colleague, 'manager'),
      },
      body: JSON.stringify({ name: 'Hijacked' }),
    })
    expect(refused.status).toBe(403)
  })

  test('the owner of a published connection sees who read with it and stops it at a limit', async ({ page }) => {
    const name = uniqueName('Shared reader')
    const connection = await seedLlmConnection(name, ['stub-perfect'], DEV)
    await backendFetch(`/api/llm/connections/${connection.id}`, {
      method: 'PATCH', headers: { ...DEV, 'Content-Type': 'application/json' }, body: JSON.stringify({ shared: true }),
    })
    const colleague = uniqueName('reader').replace(/\s+/g, '-')
    const saved = async () => {
      const own = (await llmSettings(DEV)).connections.find((c) => c.id === connection.id)!
      return { read: own.pages_this_month, limit: own.monthly_page_limit }
    }

    await page.goto('/settings?section=llm')
    const card = connectionCard(page, name)
    await expect(card.getByTestId('llm-usage')).toHaveText('0 pages this month')
    await card.getByTestId('llm-usage').click()
    await expect(card.getByTestId('llm-usage-none')).toBeVisible()
    await expect(card.getByTestId('llm-usage-person')).toHaveCount(0)
    await card.getByTestId('llm-usage-limit').fill('2')
    await card.getByTestId('llm-save').click()
    await expect(card.getByTestId('llm-usage')).toHaveText('0 of 2 pages this month')
    await expect.poll(saved).toEqual({ read: 0, limit: 2 })

    // A colleague reads three pages with it: two are sent, and the third says why it was not.
    const session = seedSession('member', colleague)
    const jobId = await seedDistinctPagesJob(uniqueName('Limited'), 3)
    await shareJob(jobId, [colleague])
    await backendFetch(`/api/jobs/${jobId}/llm/read`, {
      method: 'POST', headers: { ...identity(colleague, 'member'), 'Content-Type': 'application/json' },
      body: JSON.stringify({ model_ids: [connection.models[0].id] }),
    })
    await expect.poll(async () => {
      const { done, error, active } = await llmReadStatus(jobId)
      return { done, error, active }
    }, { timeout: 30_000 }).toEqual({ done: 2, error: 1, active: false })
    await expect.poll(saved).toEqual({ read: 2, limit: 2 })

    await page.reload()
    await expect(card.getByTestId('llm-usage')).toHaveText('2 of 2 pages this month - limit reached')
    await card.getByTestId('llm-usage').click()
    await expect(card.getByTestId('llm-usage-person')).toHaveCount(1)
    await expect(card.getByTestId('llm-usage-person').getByRole('cell')).toHaveText([colleague, '2', '0'])
    await expect(card.getByTestId('llm-usage-limit')).toHaveValue('2')
    await card.getByTestId('llm-usage-limit').fill('')
    await card.getByTestId('llm-save').click()
    await expect(card.getByTestId('llm-usage')).toHaveText('2 pages this month')
    await expect.poll(saved).toEqual({ read: 2, limit: null })

    // The colleague is told on the dataset, and is not shown the owner's numbers.
    await useSession(page.context(), session)
    await page.goto(`/jobs/${jobId}`)
    await page.getByTestId('llm-progress-failed').click()
    await expect(page.getByTestId('llm-progress-error')).toContainText(
      `${name} has reached its limit of 2 pages for this month, so this page was not sent. dev can raise the limit`)
    await page.goto('/settings?section=llm')
    await expect(card.getByTestId('llm-owner')).toHaveText('published by dev')
    await expect(card.getByTestId('llm-usage')).toHaveCount(0)
  })

  test('an endpoint that cannot be reached says so instead of failing silently', async ({ page }) => {
    const name = uniqueName('Wrong path')
    await seedLlmConnection(name, [], DEV)

    await page.goto('/settings?section=llm')
    const card = connectionCard(page, name)
    // Point it somewhere the stub does not serve, then test it.
    await card.getByTestId('llm-test').click()
    await expect(card.getByTestId('llm-test-ok')).toBeVisible()
    await connectionMenu(card, 'llm-edit')
    await page.getByTestId('llm-base-url').fill('http://llm:8000/nowhere')
    // Saving tests the new address at once.
    await page.getByTestId('llm-save').click()

    // A fixed sentence from the status alone. The stub's body names the path it was
    // asked for, and any address may be probed, so none of it is repeated.
    await expect(card.getByTestId('llm-test-failed'))
      .toHaveText('the endpoint answered 404 - check the address ends at /v1')
    await expect(card.getByTestId('llm-test-ok')).toHaveCount(0)
  })
})
