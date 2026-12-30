import { test, expect } from '../helpers/test'
import {
  backendFetch, identity, jobPageIds, pageCandidates, resetLlmStats, seedDistinctPagesJob,
  seedLlmConnection, uniqueName,
} from '../helpers/api'
import { pickModel } from '../helpers/llm'
import { scanPng } from '../helpers/image'
import { datasetAction } from '../helpers/dataset'

const DEV = identity('dev', 'admin')

// 'stub-echo' answers with the prompt it was given, so the one line it produces is the
// exact wording that reached the provider - the only honest oracle for whose prompt won.
const ECHO = 'stub-echo'

/** The prompt lives in the dialog's "What they see" section, folded away unless the
 *  dataset already has wording of its own; once opened, the editor is always ready. */
async function openPromptEditor(page: import('@playwright/test').Page) {
  const section = page.getByTestId('llm-what-they-see')
  if ((await section.getAttribute('aria-expanded')) === 'false') await section.click()
  await expect(page.getByTestId('dataset-prompt')).toBeVisible()
}

async function readAndEcho(page: import('@playwright/test').Page, jobId: string,
                           connection: string, options: { refresh?: boolean } = {}): Promise<string[]> {
  await page.goto(`/jobs/${jobId}`)
  await datasetAction(page, 'llm-read-open')
  await pickModel(page, connection, ECHO).check()
  if (options.refresh) await page.getByTestId('llm-refresh').check()
  await page.getByTestId('llm-start').click()
  const [pageId] = await jobPageIds(jobId)
  // Polled on the reading itself: a click resolves before the request it triggers is even
  // sent, so asking whether the dataset is idle would answer "yes" about the moment before.
  const readings = () => pageCandidates(pageId)
    .then((all) => all.filter((c) => c.source === 'llm' && !c.dismissed).map((c) => c.text))
  await expect.poll(readings, { timeout: 30_000 }).not.toEqual([])
  return readings()
}

/** The default prompt shows its first lines until it is edited. */
async function editDefaultPrompt(page: import('@playwright/test').Page) {
  await page.getByTestId('edit-default-prompt').click()
  await expect(page.getByTestId('default-prompt')).toBeVisible()
}

/** Sets - or clears, with null - the personal default, and waits until the backend agrees.
 *  Every test here reads as the same person, so a half-applied change would be the next
 *  test's wording. */
async function setPersonalPrompt(page: import('@playwright/test').Page, text: string | null) {
  await page.goto('/settings?section=llm')
  // It can be edited once the prompt has loaded, and with it whether there is one to reset.
  await editDefaultPrompt(page)
  if (text === null) {
    // Already the shipped wording when there is nothing to go back from.
    const reset = page.getByTestId('reset-default-prompt')
    if (await reset.count()) await reset.click()
  } else {
    await page.getByTestId('default-prompt').fill(text)
  }
  await expect.poll(async () => (await backendFetch('/api/llm/prompt', { headers: DEV })).prompt)
    .toBe(text ?? '')
}

test.describe('Scenario: deciding how the models are asked', () => {
  test('the shipped wording is shown, and a personal one replaces it everywhere at once',
    async ({ page }) => {
      const connection = uniqueName('Echo')
      await seedLlmConnection(connection, [ECHO], DEV)

      await page.goto('/settings?section=llm')
      // What every model with no wording of its own is asked with, there to read.
      await expect(page.getByTestId('default-prompt-preview')).toContainText('Never modernise')
      await expect(page.getByTestId('default-prompt')).toHaveCount(0)

      const jobId = await seedDistinctPagesJob(uniqueName('Shipped wording'), 1, 20)
      await resetLlmStats()
      expect((await readAndEcho(page, jobId, connection))[0]).toContain('Never modernise')

      // A personal default reaches the same model without touching it.
      await setPersonalPrompt(page, 'Kurrent script, 1750s. Transcribe verbatim.')
      await expect(page.getByTestId('default-prompt'))
        .toHaveText('Kurrent script, 1750s. Transcribe verbatim.')

      // Scans of its own: a dataset holding the first one's scan would reuse the reading
      // already paid for, which is the point of the cache and not what this is about.
      const second = await seedDistinctPagesJob(uniqueName('Personal wording'), 1, 30)
      expect(await readAndEcho(page, second, connection))
        .toEqual(['Kurrent script, 1750s. Transcribe verbatim.'])

      await setPersonalPrompt(page, null)
    })

  test('a dataset can be given wording of its own, seeded from what is in force',
    async ({ page }) => {
      const connection = uniqueName('Echo dataset')
      await seedLlmConnection(connection, [ECHO], DEV)
      await setPersonalPrompt(page, 'My usual rules.')
      const jobId = await seedDistinctPagesJob(uniqueName('Own wording'), 1, 40)
      await resetLlmStats()

      await page.goto(`/jobs/${jobId}`)
      await datasetAction(page, 'llm-read-open')
      await openPromptEditor(page)
      // It starts from what would be used anyway, so replacing means editing rather than
      // starting from nothing and losing the rules underneath.
      await expect(page.getByTestId('dataset-prompt')).toHaveText('My usual rules.')
      await page.getByTestId('dataset-prompt')
        .fill('My usual rules.\nThis volume is a parish register; Coop. stays Coop.')
      await pickModel(page, connection, ECHO).check()
      await page.getByTestId('llm-start').click()

      const [pageId] = await jobPageIds(jobId)
      await expect.poll(async () =>
        (await pageCandidates(pageId)).filter((c) => c.source === 'llm').map((c) => c.text),
      { timeout: 30_000 }).toEqual([
        'My usual rules.\nThis volume is a parish register; Coop. stays Coop.',
      ])

      // The dataset keeps it, and says so when the dialog reopens.
      const job = await backendFetch(`/api/jobs/${jobId}`, { headers: DEV })
      expect(job.llm_prompt).toContain('parish register')
      await setPersonalPrompt(page, null)
    })

  test('changing the wording costs nothing until the pages are asked for again',
    async ({ page }) => {
      const connection = uniqueName('Echo reread')
      await seedLlmConnection(connection, [ECHO], DEV)
      const jobId = await seedDistinctPagesJob(uniqueName('Reread'), 1, 50)
      await resetLlmStats()
      expect((await readAndEcho(page, jobId, connection))[0]).toContain('Never modernise')

      // The dataset is given its own wording, which does not touch what was read.
      await page.goto(`/jobs/${jobId}`)
      await datasetAction(page, 'llm-read-open')
      await openPromptEditor(page)
      await page.getByTestId('dataset-prompt').fill('Entirely new instructions.')
      await pickModel(page, connection, ECHO).check()
      await page.getByTestId('llm-start').click()

      const [pageId] = await jobPageIds(jobId)
      // Still the old reading: a prompt edit re-bills nothing on its own.
      await expect.poll(async () =>
        (await pageCandidates(pageId)).filter((c) => c.source === 'llm' && !c.dismissed)[0].text,
      ).toContain('Never modernise')

      // Reopening says so, with the price of asking again.
      await datasetAction(page, 'llm-read-open')
      await pickModel(page, connection, ECHO).check()
      await expect(page.getByTestId('llm-stale-prompt'))
        .toContainText('1 page read with a different prompt')

      await page.getByTestId('llm-refresh').check()
      await page.getByTestId('llm-start').click()

      // Now it reads by the new wording, and what it said before is kept but set aside.
      await expect.poll(async () =>
        (await pageCandidates(pageId)).filter((c) => c.source === 'llm' && !c.dismissed)
          .map((c) => c.text),
      { timeout: 30_000 }).toEqual(['Entirely new instructions.'])

      const superseded = (await pageCandidates(pageId))
        .filter((c) => c.source === 'llm' && c.dismissed)
      expect(superseded).toHaveLength(1)
      expect(superseded[0].text).toContain('Never modernise')
    })
})

test.describe('Scenario: a model that thinks before it answers', () => {
  // 'stub-thinking' answers with its working and no transcription until the request turns
  // thinking off - which is what a real vLLM-served reasoning model does.
  const THINKING = 'stub-thinking'

  test('it is asked not to, without anyone configuring anything', async ({ page }) => {
    const connection = uniqueName('Thinker')
    await seedLlmConnection(connection, [THINKING], DEV)
    const jobId = await seedDistinctPagesJob(uniqueName('Thinking'), 1, 60)

    await page.goto(`/jobs/${jobId}`)
    await datasetAction(page, 'llm-read-open')
    await pickModel(page, connection, THINKING).check()
    await page.getByTestId('llm-start').click()

    // Every request carries the switch, so the page is transcribed rather than reasoned at.
    const [pageId] = await jobPageIds(jobId)
    await expect.poll(async () =>
      (await pageCandidates(pageId)).filter((c) => c.source === 'llm' && !c.dismissed).length,
    { timeout: 30_000 }).toBe(6)
  })

  test('an endpoint that refuses to be quietened is asked again without the switch',
    async ({ page }) => {
      // OpenRouter answers 400 for a mandatory-reasoning model rather than ignoring the
      // field, which would fail the reading over a saving.
      const connection = uniqueName('Mandatory')
      await seedLlmConnection(connection, ['stub-mandatory-reasoning'], DEV)
      const jobId = await seedDistinctPagesJob(uniqueName('Mandatory'), 1, 62)

      await page.goto(`/jobs/${jobId}`)
      await datasetAction(page, 'llm-read-open')
      await pickModel(page, connection, 'stub-mandatory-reasoning').check()
      await page.getByTestId('llm-start').click()

      const [pageId] = await jobPageIds(jobId)
      await expect.poll(async () =>
        (await pageCandidates(pageId)).filter((c) => c.source === 'llm' && !c.dismissed).length,
      { timeout: 30_000 }).toBe(6)
      await expect(page.getByTestId('llm-progress-failed')).toHaveCount(0)
    })

  test('a model whose endpoint refuses the switch still says what went wrong',
    async ({ page }) => {
      const connection = uniqueName('Unquietable')
      const seeded = await seedLlmConnection(connection, [THINKING], DEV)
      const jobId = await seedDistinctPagesJob(uniqueName('Still thinking'), 1, 61)

      // A null in a model's own fields means "do not send this field at all" - which is
      // how an endpoint that refuses what it does not recognise is served, and the only
      // way left to reach a model that answers with its working.
      await page.goto('/settings?section=llm')
      const row = page.locator(`[data-testid="llm-connection"][data-name="${connection}"]`)
        .locator(`[data-testid="llm-model"][data-label="${connection} ${THINKING}"]`)
      await row.getByTestId('llm-model-edit').click()
      await row.getByTestId('llm-model-extra').fill('{"chat_template_kwargs": null}')
      await row.getByTestId('llm-save').click()
      await expect.poll(async () => {
        const models = (await backendFetch('/api/llm/models', { headers: DEV })).models
        return models.find((m: { id: number }) => m.id === seeded.models[0].id).extra_body
      }).toContain('chat_template_kwargs')

      await page.goto(`/jobs/${jobId}`)
      await datasetAction(page, 'llm-read-open')
      await pickModel(page, connection, THINKING).check()
      await page.getByTestId('llm-start').click()

      // The failure names the switch rather than reporting an empty transcription.
      await page.getByTestId('llm-progress-failed').click({ timeout: 30_000 })
      await expect(page.getByTestId('llm-progress-error')).toContainText('answered with its reasoning')
      await expect(page.getByTestId('llm-progress-error')).toContainText('enable_thinking')
    })

  test('a picture placed in the wording reaches the model where it stands (#35)', async ({ page }) => {
    const connection = uniqueName('Echo all')
    await seedLlmConnection(connection, ['stub-echo-all'], DEV)
    await setPersonalPrompt(page, null)
    await page.goto('/settings?section=llm')
    await page.getByTestId('llm-reference-file').setInputFiles(
      { name: 'rings.png', mimeType: 'image/png', buffer: scanPng(120, 60, 7) })
    await editDefaultPrompt(page)
    const place = page.getByTestId('prompt-place-picture')
    await expect(place).toHaveCount(1)
    const [picture] = (await backendFetch('/api/llm/references', { headers: DEV })).references
    try {
      const editor = page.getByTestId('default-prompt')
      await editor.fill('Rings mean ae: ')
      await place.click()
      await editor.pressSequentially(' Read the page.\nKeep the old spelling.')
      await expect(editor.getByTestId('prompt-picture')).toHaveCount(1)
      await expect.poll(async () => (await backendFetch('/api/llm/prompt', { headers: DEV })).prompt)
        .toBe(`Rings mean ae: {{image:${picture.id}}} Read the page.\nKeep the old spelling.`)
      await expect(page.getByTestId('default-prompt-state')).toHaveText('your own wording')

      // Reopened, the picture is back in its place.
      await page.reload()
      await expect(page.getByTestId('default-prompt-preview')).toContainText('Rings mean ae: [image] Read the page.')
      await editDefaultPrompt(page)
      await expect(page.getByTestId('default-prompt').getByTestId('prompt-picture')).toHaveAttribute(
        'data-image-id', String(picture.id))

      const jobId = await seedDistinctPagesJob(uniqueName('Placed picture'), 1, 60)
      await page.goto(`/jobs/${jobId}`)
      await datasetAction(page, 'llm-read-open')
      await pickModel(page, connection, 'stub-echo-all').check()
      await page.getByTestId('llm-start').click()
      const [pageId] = await jobPageIds(jobId)
      await expect.poll(async () => (await pageCandidates(pageId))
        .filter((c) => c.source === 'llm' && !c.dismissed).map((c) => c.text), { timeout: 30_000 })
        .toEqual(['Rings mean ae: [image] Read the page.\nKeep the old spelling.\n\nBefore the page you are shown 1 reference image. '
                  + 'The last image is the page to transcribe; everything before it is reference material and '
                  + 'is never transcribed.[image]'])
    } finally {
      // Every spec reads as this person: their prompt and pictures go back as they were.
      await backendFetch(`/api/llm/references/${picture.id}`, { method: 'DELETE', headers: DEV })
      await setPersonalPrompt(page, null)
    }
  })

  test('reference captions and ordering reach the model, and dataset prompts place dataset images (#35)',
    async ({ page }) => {
      const connection = uniqueName('Echo captions')
      await seedLlmConnection(connection, ['stub-echo-all'], DEV)
      const jobId = await seedDistinctPagesJob(uniqueName('Captioned dataset'), 1, 64)

      await page.goto(`/jobs/${jobId}`)
      await datasetAction(page, 'llm-read-open')
      await openPromptEditor(page)
      await page.getByTestId('llm-reference-file').setInputFiles([
        { name: 'first.png', mimeType: 'image/png', buffer: scanPng(120, 60, 11) },
        { name: 'second.png', mimeType: 'image/png', buffer: scanPng(120, 60, 19) },
      ])
      await expect(page.getByTestId('llm-reference')).toHaveCount(2)

      // Add a caption to the first image and reorder second before first.
      const firstCard = page.locator('[data-testid="llm-reference"][data-name="first.png"]')
      await firstCard.getByTestId('llm-reference-caption').fill('long s chart')
      await firstCard.getByTestId('llm-reference-caption').press('Enter')
      await expect.poll(async () => {
        const list = await backendFetch(`/api/llm/references?job_id=${jobId}`, { headers: DEV })
        return list.references.find((r: { filename: string }) => r.filename === 'first.png')?.caption
      }).toBe('long s chart')

      const secondCard = page.locator('[data-testid="llm-reference"][data-name="second.png"]')
      await secondCard.getByTestId('move-llm-reference-left').click()
      await expect.poll(async () => {
        const list = await backendFetch(`/api/llm/references?job_id=${jobId}`, { headers: DEV })
        return list.references.map((r: { filename: string }) => r.filename)
      }).toEqual(['second.png', 'first.png'])

      // Place first.png inline in the dataset prompt.
      const editor = page.getByTestId('dataset-prompt')
      await editor.fill('Chart: ')
      await page.locator('[data-testid="prompt-place-picture"][data-name="first.png"]').click()
      await editor.pressSequentially(' then read.')
      await pickModel(page, connection, 'stub-echo-all').check()
      await page.getByTestId('llm-start').click()

      const [pageId] = await jobPageIds(jobId)
      await expect.poll(async () => (await pageCandidates(pageId))
        .filter((c) => c.source === 'llm' && !c.dismissed).map((c) => c.text), { timeout: 30_000 })
        .toEqual([
          'Chart: [Image: long s chart]\n[image] then read.\n\nBefore the page you are shown 2 reference images. '
          + 'The last image is the page to transcribe; everything before it is reference material and '
          + 'is never transcribed.[image][image]',
        ])
    })
})
