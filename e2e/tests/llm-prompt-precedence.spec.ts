import { test, expect } from '../helpers/test'
import {
  backendFetch, identity, jobPageIds, pageCandidates, resetLlmStats, seedDistinctPagesJob,
  seedLlmConnection, uniqueName,
} from '../helpers/api'
import { pickModel } from '../helpers/llm'
import { datasetAction } from '../helpers/dataset'

const DEV = identity('dev', 'admin')
// Answers with the prompt it was given: the only honest oracle for whose wording won.
const ECHO = 'stub-echo'

async function setPersonalPrompt(text: string | null) {
  await backendFetch('/api/llm/prompt', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', ...DEV },
    body: JSON.stringify({ prompt: text ?? '' }),
  })
  expect((await backendFetch('/api/llm/prompt', { headers: DEV })).prompt).toBe(text ?? '')
}

async function seedEchoWithLegacyModelWording(connection: string, wording: string) {
  const seeded = await seedLlmConnection(connection, [ECHO], DEV)
  const model = seeded.models[0]
  await backendFetch(`/api/llm/models/${model.id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', ...DEV },
    body: JSON.stringify({ prompt: wording }),
  })
  return model.id
}

test.describe('Scenario: prompt hierarchy and run-time choice (#35)', () => {
  test.afterEach(async () => setPersonalPrompt(null))

  test('legacy per-model wording is retired; personal default wins and legacy note is clearable', async ({ page }) => {
    const connection = uniqueName('Echo legacy model')
    await seedEchoWithLegacyModelWording(connection, 'Legacy model rules.')
    await setPersonalPrompt('My usual rules.')
    const jobId = await seedDistinctPagesJob(uniqueName('Retired model prompt'), 1, 50)
    await resetLlmStats()

    await page.goto(`/jobs/${jobId}`)
    await datasetAction(page, 'llm-read-open')
    await pickModel(page, connection, ECHO).check()
    await page.getByTestId('llm-start').click()

    const [pageId] = await jobPageIds(jobId)
    await expect.poll(async () =>
      (await pageCandidates(pageId)).filter((c) => c.source === 'llm').map((c) => c.text),
    { timeout: 30_000 }).toEqual(['My usual rules.'])

    // Settings still shows the retired wording read-only so nothing is silently lost.
    await page.goto('/settings?section=llm')
    const card = page.locator(`[data-testid="llm-connection"][data-name="${connection}"]`)
    await card.getByTestId('llm-model-edit').click()
    await expect(card.getByTestId('llm-legacy-prompt')).toContainText('Legacy model rules.')
    await card.getByTestId('llm-legacy-prompt-clear').click()
    await expect(card.getByTestId('llm-legacy-prompt')).toHaveCount(0)
  })

  test("switching between Dataset's prompt and Your prompt is remembered without erasing the dataset's",
    async ({ page }) => {
      const connection = uniqueName('Echo choice')
      await seedLlmConnection(connection, [ECHO], DEV)
      await setPersonalPrompt('Personal default rules.')
      const jobId = await seedDistinctPagesJob(uniqueName('Choice run'), 1, 60)
      await backendFetch(`/api/jobs/${jobId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', ...DEV },
        body: JSON.stringify({ llm_prompt: 'Dataset-specific rules.' }),
      })

      await page.goto(`/jobs/${jobId}`)
      await datasetAction(page, 'llm-read-open')
      await pickModel(page, connection, ECHO).check()
      // Dataset already has a prompt, so What they see is open on arrival.
      await expect(page.getByTestId('dataset-prompt')).toHaveText('Dataset-specific rules.')
      await page.getByTestId('llm-prompt-choice').getByRole('button', { name: 'Your prompt' }).click()
      await expect(page.getByTestId('user-prompt-preview')).toHaveText('Personal default rules.')
      await page.getByTestId('llm-start').click()

      const [pageId] = await jobPageIds(jobId)
      await expect.poll(async () =>
        (await pageCandidates(pageId)).filter((c) => c.source === 'llm' && !c.dismissed).map((c) => c.text),
      { timeout: 30_000 }).toEqual(['Personal default rules.'])

      // Dataset prompt was kept intact, and the choice ('user') was remembered on the job.
      const job = await backendFetch(`/api/jobs/${jobId}`, { headers: DEV })
      expect(job.llm_prompt).toBe('Dataset-specific rules.')
      expect(job.llm_prompt_source).toBe('user')
    })
})
