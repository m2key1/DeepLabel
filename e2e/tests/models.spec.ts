import { createHash } from 'node:crypto'
import { test, expect } from '../helpers/test'
import { OCR_READER, backendFetch, createGroup, createJob, createTraining, getTrainingProgress, identity, importStubModel, listEvaluations, listRegistryModels, listTrainings, markLinesChecked, markTestPages, moveJobToGroup, SEEDER_SANDBOX, seedCompletedJob, seedDistinctPagesJob, setModelColumn, TEST_SCAN_WIDTH, uniqueName, waitForJobStatus } from '../helpers/api'
import { seedSession, useSession } from '../helpers/session'
import { cancelledRun, datasetOption, pickDataset, startTraining, taskSection, testSetOption, versionRow } from '../helpers/training'

test.describe('Scenario: the model registry', () => {
  test("each stage's backend brings its builtin model as the default", async ({ page }) => {
    const models = await listRegistryModels()
    await page.goto('/models')
    for (const [tab, task] of [['OCR', 'ocr'], ['Layout detection', 'layout'], ['Line segmentation', 'lines']] as const) {
      await page.getByRole('tab', { name: new RegExp(`^${tab}`) }).click()
      const builtin = models.find((m) => m.task === task && m.source === 'backend')!
      const family = taskSection(page, task).getByTestId('model-family').and(page.locator(`[data-root="${builtin.id}"]`))
      await expect(family.getByTestId('family-name')).toHaveText('stub (builtin)')
      await expect(family).toContainText("its backend's own")
      // The family holding the default starts open, the default marked on its graph.
      const row = family.locator(`[data-testid="version-row"][data-version="m${builtin.id}"]`)
      await expect(row.getByTestId('version-default')).toHaveAttribute('aria-label', 'Default')
      await expect(row.getByTestId('version-tag')).toHaveCount(0)
    }
  })

  test('training on checked lines registers an OCR model that can become the default', async ({ page }) => {
    // Two pages that differ: the split divides pages by content hash, so two copies of one
    // scan would be a single key and nothing would land in validation.
    const datasetName = uniqueName('Trainable')
    const jobId = await seedDistinctPagesJob(datasetName, 2)
    await markLinesChecked(jobId, 12)
    const modelName = uniqueName('OCR finetune')

    await page.goto('/models')
    // Every stage is trained from here, so each one offers the way in - at an address
    // of its own, so the form can be linked to and reopened.
    for (const [title, task] of [['Layout detection', 'layout'], ['Line segmentation', 'lines'],
                                 ['OCR', 'ocr']] as const) {
      await page.getByRole('tab', { name: new RegExp(`^${title}`) }).click()
      await expect(taskSection(page, task).getByTestId('train-model'))
        .toHaveAttribute('href', `/models/train?task=${task}`)
    }

    const ocrSection = taskSection(page, 'ocr')
    await ocrSection.getByTestId('train-model').click()

    await page.getByLabel('Model name').fill(modelName)
    await page.getByLabel('Description').fill('Trained on the e2e smoke set')
    // The dataset shows its eligible line count.
    const dataset = await datasetOption(page, datasetName)
    await expect(dataset.getByText('12', { exact: true })).toBeVisible()
    await dataset.getByRole('checkbox').check()
    await expect(page.getByText('12 checked lines selected')).toBeVisible()
    await expect(page.getByLabel('Base model')).toHaveValue(/\d+/)
    // Tuning knobs live behind the advanced toggle.
    await expect(page.getByLabel('Epochs', { exact: true })).toHaveCount(0)
    await page.getByTestId('advanced-toggle').click()
    // Blank fields show the default the trainer will really use - as its model backend
    // declares it (the stub trains three epochs), never typed into the app.
    await expect(page.getByLabel('Epochs', { exact: true })).toHaveAttribute('placeholder', '3')
    await expect(page.getByLabel('Learning rate')).toHaveAttribute('placeholder', '0.0001')
    await expect(page.getByTestId('submit-summary')).toContainText('3 epochs · batch 8 · lr 0.0001')
    await expect(page.getByTestId('trains-on-backend')).toHaveText('Trains on model backend "ocr", with the settings it offers.')
    // The split divides pages: 30% of this dataset's two pages is one valid page.
    await page.getByLabel('Validation pages').selectOption('30')
    await expect(page.getByTestId('submit-summary')).toContainText('validation on 30% of pages, at random')
    await page.getByLabel('Epochs', { exact: true }).fill('1')
    await page.getByLabel('Learning rate').fill('0.00005')
    // A run from a trained model stops early by default (decision 313); its patience is sent along.
    await expect(page.getByTestId('early-stop-toggle')).toBeChecked()
    await expect(page.getByLabel('Patience')).toBeEnabled()
    await page.getByLabel('Patience').fill('5')
    // Every other knob sits in a manifest group, blank until tuned. Two are tuned here:
    // a number and a switch, so both value types travel to the record.
    const schedule = page.getByTestId('knob-group').filter({ has: page.getByText('Schedule', { exact: true }) })
    await schedule.locator('summary').click()
    await expect(page.getByLabel('Warmup epochs', { exact: true })).toHaveAttribute('placeholder', '1')
    await page.getByLabel('Warmup epochs', { exact: true }).fill('2')
    const fineTuning = page.getByTestId('knob-group').filter({ has: page.getByText('Fine-tuning', { exact: true }) })
    await fineTuning.locator('summary').click()
    await expect(page.getByRole('combobox', { name: 'Freeze backbone' })).toHaveValue('')
    await page.getByRole('combobox', { name: 'Freeze backbone' }).selectOption('on')
    await expect(page.getByTestId('tuned-count')).toHaveText('· 2 tuned')
    await expect(page.getByTestId('submit-summary')).toContainText('2 more knobs tuned')
    await startTraining(page)

    // The run walks the queue (snapshot -> stub trainer -> registered model).
    const run = page.getByTestId('training-row').filter({ hasText: modelName })
    await expect(run.getByText('done')).toBeVisible({ timeout: 30_000 })

    // Opening the run shows the charts and log from the progress contract, and the
    // backend serves the exact per-epoch points the trainer wrote.
    await run.getByTestId('training-open').click()
    // One chart per metric the trainer reported, discovered from the points rather
    // than listed anywhere in the frontend.
    await page.getByRole('tab', { name: 'Training' }).click()
    // Three the trainer wrote, and two worked out from its timestamps and the split.
    await expect(page.getByTestId('metric-chart')).toHaveCount(5)
    await expect(page.locator('[data-testid="metric-chart"][data-metric="cer"]')).toBeVisible()
    await expect(page.locator('[data-testid="metric-chart"][data-metric="loss"]')).toBeVisible()
    await expect(page.locator('[data-testid="metric-chart"][data-metric="time/epoch_seconds"]')).toContainText('time per epoch')
    await expect(page.locator('[data-testid="metric-chart"][data-metric="time/items_per_s"]')).toContainText('throughput')
    // The point of the whole arrangement: `train/grad_norm` is a key the app has never
    // heard of, and it still gets a chart, under the label the backend declared for it,
    // carrying the exact last reading the stub trainer wrote (3.0 / 3).
    const unknown = page.locator('[data-testid="metric-chart"][data-metric="train/grad_norm"]')
    await expect(unknown).toContainText('gradient norm')
    // 3.0 / 3 at the last epoch, declared a plain number.
    await expect(unknown.getByTestId('metric-latest')).toHaveText('1')
    // And a metric it does know keeps its own units rather than that fallback.
    await expect(page.locator('[data-metric="cer"]').getByTestId('metric-latest'))
      .toHaveText('10.00%')
    // The plot fills the tile it is given. A viewBox with a fixed aspect letterboxes
    // itself inside a wide card, which reads as a chart floating in empty space.
    const tile = page.locator('[data-testid="metric-chart"][data-metric="cer"]')
    const plot = tile.getByRole('img')
    const tileBox = (await tile.boundingBox())!
    const plotBox = (await plot.boundingBox())!
    expect(plotBox.width).toBeGreaterThan(tileBox.width - 24)
    // And the line drawn in it spans that width, rather than a scaled-down slice of it.
    const line = (await tile.locator('path[data-line="smoothed"]').boundingBox())!
    expect(line.width).toBeGreaterThan(plotBox.width * 0.7)

    // The best epoch is the checkpoint that gets registered - the page names it: the stub
    // trainer's best CER came at epoch 3.
    await expect(page.locator('[data-testid="training-facts"] [data-fact="kept"] dd')).toHaveText('Epoch 3')
    await expect(page.getByTestId('run-log')).toContainText('stub trainer: epoch 3/3 done')
    const trainingId = (await listTrainings()).find((t) => t.name === modelName)!.id
    // Points also carry a ts stamp per epoch, so the chart can derive durations.
    const progress = (await getTrainingProgress(trainingId)).points
    expect(progress).toMatchObject([
      { epoch: 1, loss: 2.5, cer: 0.5 },
      { epoch: 2, loss: 1.5, cer: 0.3 },
      { epoch: 3, loss: 0.5, cer: 0.1 },
    ])
    expect(progress.every((p) => typeof p.ts === 'number')).toBe(true)

    // The tuned knobs travelled into the training record, typed - and only those: a
    // blank field stores nothing, so the trainer keeps its own default.
    const training = (await listTrainings()).find((t) => t.name === modelName)!
    expect(training.hyperparams).toEqual({
      learning_rate: 0.00005, patience: 5, warmup_epochs: 2, freeze_backbone: true,
    })

    // Auto-eval: the new model and its base were scored once each on the same valid split,
    // in the mode Automatic reads them with - the stub has no token decoder, so reranked (#122).
    await expect
      .poll(async () =>
        (await listEvaluations()).filter((e) => e.training_id === trainingId && e.status === 'done').length,
        { timeout: 60_000 })
      .toBe(2)
    const trainedId = (await listRegistryModels()).find((m) => m.name === modelName)!.id
    const autoEvals = (await listEvaluations()).filter((e) => e.training_id === trainingId)
    expect(autoEvals.map((e) => `${e.model_id} ${e.decode}`).sort())
      .toEqual([`${trainedId} rescored`, `${training.base_model_id} rescored`].sort())
    const freshEval = autoEvals.find((e) => e.model_id === trainedId)!
    // A model tuned from the builtin one reads every line exactly; the eval ran on
    // exactly the snapshot's valid lines.
    expect(freshEval.cer).toBe(0)
    expect(freshEval.line_count).toBe(training.snapshot_counts!.val)
    await page.reload()
    // Both sides of the valid split are scored, so the run answers "did it help?".
    const valid = (role: string) => page.locator(`[data-testid="score-row"][data-role="${role}"] [data-material="valid"]`)
    await expect(valid('base').getByRole('link')).toHaveText(`${(autoEvals.find((e) => e.model_id === training.base_model_id)!.cer! * 100).toFixed(2)}%`)
    await expect(valid('new').getByRole('link')).toHaveText('0.00%')
    // The record shows what the run was tuned to, so runs stay comparable.
    await page.getByRole('tab', { name: 'Training' }).click()
    const settings = page.getByTestId('run-settings')
    await expect(settings).toContainText('learning rate')
    await expect(settings).toContainText('0.00005')
    await expect(settings).toContainText('warmup epochs')
    await expect(settings).toContainText('freeze backbone')
    await expect(settings).toContainText("the model's own")
    const registered = (await listRegistryModels()).find((m) => m.name === modelName)!
    const builtinOcr = (await listRegistryModels()).find((m) => m.task === 'ocr' && m.source === 'backend')!
    // How a model came to be, what its trainer reported and where its files are: under Details.
    await page.goto(`/models/${registered.id}?tab=details`)
    await expect(page.getByTestId('model-source')).toHaveText('Trained')
    await expect(page.getByTestId('model-metric-val_metric')).toHaveText('validation cer42.00%')

    // The result is in the weight store by content, for model backends to fetch: the stub
    // trainer writes the bytes 'stub-checkpoint <run id>'.
    const checkpoint = `stub-checkpoint ${trainingId}`
    const stubCheckpoint = createHash('sha256').update(checkpoint).digest('hex')
    expect((await listRegistryModels()).find((m) => m.name === modelName)!.files).toEqual(
      [{ role: 'weights', filename: 'model.ckpt', sha256: stubCheckpoint, size: checkpoint.length }])
    await expect(page.getByTestId('model-files')).toHaveAttribute('data-roles', 'weights')
    await expect(page.getByTestId('model-files')).toHaveText(`${stubCheckpoint.slice(0, 8)} · ${checkpoint.length} B`)
    // The lineage ends in this model, fine-tuned from the base the form picked.
    const base = (await listRegistryModels(true)).find((m) => m.id === registered.trained_from)!
    await expect(page.getByTestId('lineage-step').last()).toHaveText(modelName)
    await expect(page.getByTestId('lineage-step').nth(-2)).toHaveText(base.name)

    const header = page.getByRole('heading', { level: 1 })
    await expect(header.getByText('★ DEFAULT')).toHaveCount(0)
    await page.getByRole('button', { name: 'Set default' }).click()
    await expect(header.getByText('★ DEFAULT')).toBeVisible()
    await expect.poll(async () => (await listRegistryModels()).find((m) => m.id === registered.id)?.is_default)
      .toBe(true)

    // The former builtin default lost the badge but can be restored.
    await page.goto(`/models/${builtinOcr.id}?tab=details`)
    await expect(page.getByTestId('model-files')).toHaveText('not stored')
    await expect(header.getByText('★ DEFAULT')).toHaveCount(0)
    await page.getByRole('button', { name: 'Set default' }).click()
    await expect(header.getByText('★ DEFAULT')).toBeVisible()
    await expect.poll(async () => (await listRegistryModels()).find((m) => m.id === builtinOcr.id)?.is_default)
      .toBe(true)

    // The wizard description landed on the model page and stays editable.
    await page.goto(`/models/${registered.id}`)
    await expect(page.getByTestId('model-notes')).toHaveText('Trained on the e2e smoke set')
    await page.getByRole('button', { name: 'Edit' }).click()
    await page.getByLabel('Description').fill('Updated notes')
    await page.getByRole('button', { name: 'Save' }).click()
    await expect(page.getByTestId('model-notes')).toHaveText('Updated notes')
    await expect
      .poll(async () => (await listRegistryModels()).find((m) => m.name === modelName)?.notes)
      .toBe('Updated notes')

    // Deleting the run is blocked while its model is active, allowed once archived.
    page.on('dialog', (dialog) => dialog.accept())
    await page.goto('/models?tab=runs')
    await run.getByTestId('run-actions').click()
    await run.getByTestId('delete-training').click()
    await expect(page.getByText(/archive the model first/)).toBeVisible()
    await page.goto(`/models/${registered.id}`)
    await page.getByTestId('archive-model').click()
    await expect(header.getByText('ARCHIVED')).toBeVisible()
    await page.goto('/models?tab=runs')
    await run.getByTestId('run-actions').click()
    await run.getByTestId('delete-training').click()
    await expect(run).toHaveCount(0)
    await expect
      .poll(async () => (await listTrainings()).some((t) => t.name === modelName))
      .toBe(false)
    // Even the archived row is gone - the model record was removed with its checkpoint.
    await expect
      .poll(async () => (await listRegistryModels(true)).some((m) => m.name === modelName))
      .toBe(false)
  })

  // Rerunning used to mean reading a finished run's settings off the card and retyping
  // thirty of them, which is how a "same run, bigger card" comparison quietly becomes a
  // comparison of two different runs.
  test('a finished run reopens prefilled, and its batch follows the target', async ({ page }) => {
    const jobId = await seedCompletedJob(uniqueName('Rerunnable'), 2)
    await markLinesChecked(jobId, 12)
    const holdoutName = uniqueName('Rerun test set')
    const holdoutId = await seedDistinctPagesJob(holdoutName, 1, 100, TEST_SCAN_WIDTH)
    await markLinesChecked(holdoutId, 6)
    await markTestPages(holdoutId)
    const secondName = uniqueName('Rerun second test set')
    const secondId = await seedDistinctPagesJob(secondName, 1, 101, TEST_SCAN_WIDTH)
    await markLinesChecked(secondId, 6)
    await markTestPages(secondId)
    const sourceName = uniqueName('Local run')
    // Someone else's run, submitted with settings no default would produce.
    await createTraining({
      task: 'ocr', name: sourceName, dataset_job_ids: [jobId], target: 'local',
      description: 'the one worth repeating',
      epochs: 1, batch_size: 4, val_fraction: 0.3,
      split_strategy: 'stratified', test_job_ids: [holdoutId, secondId],
      hyperparams: { learning_rate: 0.00005, patience: 5, warmup_epochs: 2 },
    })
    await expect
      .poll(async () => (await listTrainings()).find((t) => t.name === sourceName)?.status,
            { timeout: 60_000 })
      .toBe('done')

    await page.goto('/models?tab=runs')
    const source = page.getByTestId('training-row').filter({ hasText: sourceName })
    // Every run is everyone's to see, under the name of whoever started it.
    await expect(source).toContainText('e2e-seeder')
    await source.getByTestId('run-actions').click()
    await source.getByTestId('rerun-training').click()

    // Every field the run was submitted with, back in the control that sets it - and the
    // advanced panel already open, since that is where most of them live.
    await expect(page.getByRole('heading', { name: `Rerun ${sourceName}` })).toBeVisible()
    await expect(page.getByLabel('Model name')).toHaveValue(`${sourceName} rerun`)
    await expect(page.getByLabel('Description')).toHaveValue('the one worth repeating')
    await expect(page.getByText('12 checked lines selected')).toBeVisible()
    const testSets = page.getByTestId('training-test-sets')
    await expect(testSets.getByRole('checkbox', { name: holdoutName })).toBeChecked()
    await expect(testSets.getByRole('checkbox', { name: secondName })).toBeChecked()
    await expect(page.getByLabel('Validation data')).toHaveValue('stratified')
    // The run left the trainer its own stack, so the rerun does too - the task's default
    // pipeline does not get adopted underneath it.
    await expect(page.getByLabel('Augmentation', { exact: true })).toHaveValue('builtin')
    await expect(page.getByLabel('Epochs', { exact: true })).toHaveValue('1')
    await expect(page.getByLabel('Batch size')).toHaveValue('4')
    await expect(page.getByLabel('Learning rate')).toHaveValue('0.00005')
    await expect(page.getByTestId('early-stop-toggle')).toBeChecked()
    await expect(page.getByLabel('Patience')).toHaveValue('5')
    // By attribute, not by the summary's text: it now also carries a tuned count.
    await page.locator('[data-testid="knob-group"][data-group="Schedule"] summary').click()
    await expect(page.getByLabel('Warmup epochs', { exact: true })).toHaveValue('2')
    await expect(page.getByTestId('tuned-count')).toHaveText('· 1 tuned')
    await expect(page.getByTestId('rerun-notes')).toHaveCount(0)

    // The point of the button: the same run, other hardware. A batch measured for the
    // card that run had does not travel to a different one.
    await page.getByRole('radio', { name: /Cluster/ }).check()
    await expect(page.getByLabel('GPU type')).toBeVisible()
    await expect(page.getByLabel('Batch size')).toHaveValue('')
    await expect(page.getByTestId('rerun-notes')).toContainText('batch size is cleared')
    // This stack names a cluster it can never reach, so the submit stops at the session
    // the dialog insists on; what the cluster does with the run belongs to the backend
    // tests. Switching back is what proves the batch came from the target and not from
    // a field that had been emptied for good.
    await expect(page.getByTestId('cluster-session')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Next', exact: true })).toBeDisabled()
    await page.getByRole('radio', { name: 'Local GPU' }).check()
    await expect(page.getByLabel('Batch size')).toHaveValue('4')
    await expect(page.getByTestId('rerun-notes')).toHaveCount(0)
    await startTraining(page)

    // The new run carries every setting of the old one, under a name of its own.
    const rerunName = `${sourceName} rerun`
    await expect
      .poll(async () => (await listTrainings()).find((t) => t.name === rerunName), { timeout: 30_000 })
      .toMatchObject({
        task: 'ocr', target: 'local', owner: 'dev', batch_size: 4, gpu_type: null, gpu_count: null,
        epochs: 1, val_fraction: 0.3, split_strategy: 'stratified', augmentation: null,
        description: 'the one worth repeating',
        dataset_job_ids: [jobId], valid_job_ids: [], test_job_ids: [holdoutId, secondId],
        hyperparams: { learning_rate: 0.00005, patience: 5, warmup_epochs: 2 },
      })
    const rerun = page.getByTestId('training-row').filter({ hasText: rerunName })
    await expect(rerun).toContainText('local')
    await expect(rerun).toContainText('you')
  })

  // A run registers its model under its own name, so two runs under one name leave a pair
  // nothing downstream can tell apart.
  test('a name another run is already training under is refused in the dialog', async ({ page }) => {
    const datasetName = uniqueName('Name clash')
    const jobId = await seedCompletedJob(datasetName, 1)
    await markLinesChecked(jobId, 6)
    const taken = uniqueName('Queued run')
    await createTraining({ task: 'ocr', name: taken, dataset_job_ids: [jobId], target: 'local' })

    await page.goto('/models')
    const ocrSection = taskSection(page, 'ocr')
    await ocrSection.getByTestId('train-model').click()
    // Everything else about the submit is in order, so the name is the only thing left
    // that can hold it back.
    await pickDataset(page, datasetName)
    await page.getByLabel('Model name').fill(taken)

    await expect(page.getByTestId('name-taken')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Next', exact: true })).toBeDisabled()
    // A name nobody holds clears it, so the warning is about this name and not the field.
    await page.getByLabel('Model name').fill(`${taken} two`)
    await expect(page.getByTestId('name-taken')).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Next', exact: true })).toBeEnabled()
  })

  // The evaluate dialog listed every dataset flat while the training dialog grouped them, so
  // the same datasets read as two different sets depending on which button you pressed.
  test('the evaluate dialog puts a dataset under its project, like training does',
    async ({ page }) => {
      const grouped = uniqueName('In a project')
      const loose = uniqueName('No project')
      const groupName = uniqueName('Eval project')
      const groupedJob = await seedCompletedJob(grouped, 1)
      const looseJob = await seedCompletedJob(loose, 1)
      await markLinesChecked(groupedJob, 3)
      await markLinesChecked(looseJob, 2)
      await moveJobToGroup(groupedJob, (await createGroup(groupName)).id)
      const builtin = (await listRegistryModels()).find((m) => m.task === 'ocr' && m.source === 'backend')!

      await page.goto(`/models/${builtin.id}`)
      await page.getByRole('button', { name: 'Evaluate…' }).click()

      const section = page.locator(`[data-testid="dataset-group"][data-group="${groupName}"]`)
      await expect(section).toHaveCount(1)
      await section.getByRole('button', { name: groupName }).click()
      await expect(section.getByText(grouped)).toBeVisible()
      // The one with no project stays in its creator's Sandbox, not in this project's section.
      await expect(section.getByText(loose)).toHaveCount(0)
      const sandbox = page.locator(`[data-testid="dataset-group"][data-group="${SEEDER_SANDBOX}"]`)
      await sandbox.getByRole('button', { name: SEEDER_SANDBOX }).click()
      await expect(sandbox.getByText(loose)).toBeVisible()

      // And the project header picks its own datasets, which a flat list cannot do.
      await section.getByRole('button', { name: 'Add all' }).click()
      await expect(page.getByText('3 checked lines selected')).toBeVisible()
    })

  test('a model is benchmarked on chosen datasets, per-dataset scores included', async ({ page }) => {
    const name = uniqueName('Golden set')
    const secondName = uniqueName('Silver set')
    const jobId = await seedCompletedJob(name, 1)
    const secondJob = await seedCompletedJob(secondName, 1)
    await markLinesChecked(jobId, 3)
    await markLinesChecked(secondJob, 2)
    const reader = { id: importStubModel('ocr', `${name} reader`, 'stub-misread') }

    await page.goto(`/models/${reader.id}`)
    await page.getByRole('button', { name: 'Evaluate…' }).click()
    await pickDataset(page, name)
    await pickDataset(page, secondName)
    await expect(page.getByText('5 checked lines selected')).toBeVisible()
    await page.getByRole('button', { name: 'Start evaluation' }).click()

    // Backend oracle: the run scores exactly the datasets' checked lines and attributes
    // them per dataset. Five header lines of 20 characters, read with one case error, one
    // digit error and one lost space plus a stray full stop: 4 edits over 100 characters.
    await expect
      .poll(async () =>
        (await listEvaluations()).find(
          (e) => e.model_id === reader.id && e.source.jobs?.includes(jobId) && e.status === 'done'),
        { timeout: 30_000 })
      .toMatchObject({ cer: 0.04, line_count: 5, decode: 'beam' })
    const done = (await listEvaluations()).find(
      (e) => e.model_id === reader.id && e.source.jobs?.includes(jobId) && e.status === 'done')!
    expect(Object.fromEntries(done.breakdown!.map((b) => [b.job_id, b.lines])))
      .toEqual({ [jobId]: 3, [secondJob]: 2 })

    // Every evaluation of the model is under Details; the per-dataset rows sit behind their toggle.
    await page.getByRole('tab', { name: 'Details' }).click()
    const scored = page.getByTestId('eval-row').filter({ hasText: name })
    await expect(scored).toContainText('5 lines')
    const line = page.locator('div', { has: scored }).last()
    await expect(line.getByTestId('breakdown-row')).toHaveCount(0)
    await scored.getByTestId('breakdown-toggle').click()
    await expect(line.getByTestId('breakdown-row')).toHaveCount(2)
    await expect(line.getByTestId('breakdown-row').filter({ hasText: name })).toContainText('3 lines')
  })

  test('the test pages of a dataset are held out of training and scored', async ({ page }) => {
    const trainName = uniqueName('Testset train')
    const testName = uniqueName('Testset held out')
    const trainJob = await seedCompletedJob(trainName, 1)
    const testJob = await seedDistinctPagesJob(testName, 1, 105, TEST_SCAN_WIDTH)
    await markLinesChecked(trainJob, 3)
    await markLinesChecked(testJob, 2)
    await markTestPages(testJob)
    const modelName = uniqueName('OCR testset')

    await page.goto('/models')
    const ocrSection = taskSection(page, 'ocr')
    await ocrSection.getByTestId('train-model').click()

    await page.getByLabel('Model name').fill(modelName)
    await pickDataset(page, trainName)
    await (await testSetOption(page, testName)).getByRole('checkbox').check()
    await page.getByTestId('advanced-toggle').click()
    await page.getByLabel('Epochs', { exact: true }).fill('1')
    // The summary names what will actually run, hidden defaults included.
    await expect(page.getByTestId('submit-summary')).toContainText(`test: ${testName}`)
    await startTraining(page)

    const run = page.getByTestId('training-row').filter({ hasText: modelName })
    await expect(run.getByText('done')).toBeVisible({ timeout: 30_000 })

    // Backend oracle: the training dataset's checked lines train, the test pages neither
    // train nor validate.
    await expect
      .poll(async () => (await listTrainings()).find((t) => t.name === modelName))
      .toMatchObject({ split_strategy: 'uniform', valid_job_ids: [], test_job_ids: [testJob],
                       snapshot_counts: { train: 3, val: 0 } })

    // Finishing queued a test-set score for the new model and its base alike - one
    // headline number each, in the mode Automatic reads them with, on the test pages.
    const trainingId = (await listTrainings()).find((t) => t.name === modelName)!.id
    await expect
      .poll(async () =>
        (await listEvaluations())
          .filter((e) => e.training_id === trainingId && e.source.jobs?.[0] === testJob)
          .map((e) => [e.decode, e.source.test_pages]))
      .toEqual([['rescored', true], ['rescored', true]])

    // The model page leads with that score, and lists the evaluation under Details.
    const modelId = (await listRegistryModels()).find((m) => m.name === modelName)!.id
    const testScoreOf = async () => (await listEvaluations()).find(
      (e) => e.model_id === modelId && e.training_id === trainingId && e.source.jobs?.[0] === testJob)
    await expect.poll(async () => (await testScoreOf())?.status, { timeout: 30_000 }).toBe('done')
    const testScore = (await testScoreOf())!
    await page.goto(`/models/${modelId}`)
    await expect(page.locator(`[data-testid="score-row"][data-role="new"] [data-material="${testJob}"]`))
      .toContainText(`${(testScore.cer! * 100).toFixed(2)}%`)
    await page.getByRole('tab', { name: 'Details' }).click()
    await expect(page.getByTestId('eval-row').filter({ hasText: `test pages of ${testName}` })).toHaveCount(1)
  })

  test('the run list filters by stage and state, and lays two runs over each other',
    async ({ page }) => {
      const dataset = await seedCompletedJob(uniqueName('Compare data'), 1)
      await markLinesChecked(dataset, 3)
      const names = [uniqueName('Compare A'), uniqueName('Compare B')]
      for (const name of names) {
        await createTraining({ task: 'ocr', name, dataset_job_ids: [dataset], epochs: 1 })
      }
      await page.goto('/models?tab=runs')
      const rows = page.getByTestId('training-row')
      for (const name of names) {
        await expect(rows.filter({ hasText: name }).getByText('done')).toBeVisible({ timeout: 30_000 })
      }

      // A stage these two did not run under hides them; back to all brings them back, so
      // their absence is the filter and not a broken locator. Only these two are looked
      // at: other specs leave layout and running trainings of their own on the stack.
      const filters = page.getByTestId('run-filters')
      await filters.getByRole('button', { name: 'layout', exact: true }).click()
      for (const name of names) await expect(rows.filter({ hasText: name })).toHaveCount(0)
      await filters.getByRole('button', { name: 'all stages' }).click()
      for (const name of names) await expect(rows.filter({ hasText: name })).toHaveCount(1)

      // The same for state: these two are finished, so "running" hides them.
      await filters.getByRole('button', { name: 'running', exact: true }).click()
      for (const name of names) await expect(rows.filter({ hasText: name })).toHaveCount(0)
      await filters.getByRole('button', { name: 'all', exact: true }).click()
      for (const name of names) await expect(rows.filter({ hasText: name })).toHaveCount(1)

      // Two picked, and the charts carry one line per run - named, so the legend is not
      // colour alone.
      await expect(page.getByTestId('run-compare')).toHaveCount(0)
      for (const name of names) {
        await rows.filter({ hasText: name }).getByTestId('compare-pick').check()
      }
      await page.getByTestId('compare-runs').click()
      const panel = page.getByTestId('run-compare')
      await expect(panel).toContainText('Comparing 2 runs')
      const cer = panel.locator('[data-testid="metric-chart"][data-metric="cer"]')
      await expect(cer.locator('path[data-line="smoothed"]')).toHaveCount(2)
      for (const name of names) await expect(cer).toContainText(name)

      // The model each run registered is named beside it, and the model's page is the run's:
      // it says what the run trained on.
      const runRow = rows.filter({ hasText: names[0] })
      const registered = (await listRegistryModels()).find((m) => m.name === names[0])!
      await expect(runRow.getByTestId('run-model')).toHaveAttribute('href', `/models/${registered.id}`)
      await expect(runRow.getByTestId('run-model')).toHaveAttribute('title', names[0])
      await page.goto(`/models/${registered.id}`)
      await expect(page.getByRole('heading', { level: 1, name: names[0] })).toBeVisible()
      await expect(page.locator(`[data-testid="trained-on-row"][data-job="${dataset}"]`)).toBeVisible()
    })

  test('a run can be scored on several test sets at once', async ({ page }) => {
    const trainName = uniqueName('Two sets train')
    const trainJob = await seedCompletedJob(trainName, 1)
    await markLinesChecked(trainJob, 3)
    const names = [uniqueName('First test set'), uniqueName('Second test set')]
    const ids: string[] = []
    for (const [i, name] of names.entries()) {
      const id = await seedDistinctPagesJob(name, 1, 110 + i, TEST_SCAN_WIDTH)
      await markLinesChecked(id, 2)
      await markTestPages(id)
      ids.push(id)
    }
    const modelName = uniqueName('OCR two test sets')

    await page.goto('/models/train?task=ocr')
    await page.getByLabel('Model name').fill(modelName)
    await pickDataset(page, trainName)
    for (const name of names) await (await testSetOption(page, name)).getByRole('checkbox').check()
    await expect(page.getByTestId('submit-summary')).toContainText(`test: ${names[0]}, ${names[1]}`)
    // Unticking one takes it off again.
    await (await testSetOption(page, names[1])).getByRole('checkbox').uncheck()
    await expect(page.getByTestId('submit-summary')).not.toContainText(names[1])
    await (await testSetOption(page, names[1])).getByRole('checkbox').check()
    await startTraining(page)

    // Backend oracle: the run holds both, in the order they were ticked.
    await expect
      .poll(async () => (await listTrainings()).find((t) => t.name === modelName)?.test_job_ids)
      .toEqual(ids)

    // Scored once trained, base and new alike, each with a figure per test set as well as
    // the one over both.
    const run = page.getByTestId('training-row').filter({ hasText: modelName })
    await expect(run.getByText('done')).toBeVisible({ timeout: 30_000 })
    const training = (await listTrainings()).find((t) => t.name === modelName)!
    const testScores = async () => (await listEvaluations())
      .filter((e) => e.training_id === training.id && e.source.test_pages && e.status === 'done')
    await expect.poll(async () => (await testScores()).map((e) => [
      e.model_id === training.model_id ? 'new' : 'base',
      (e.breakdown as { job_id: string }[] | null)?.map((row) => row.job_id).sort(),
    ]).sort(), { timeout: 60_000 }).toEqual([['base', [...ids].sort()], ['new', [...ids].sort()]])

    // The model's Scores show each test set on its own and all of them together.
    await page.goto(`/models/runs/${training.id}`)
    const trained = (await testScores()).find((e) => e.model_id === training.model_id)!
    const cell = (material: string) =>
      page.locator(`[data-testid="score-row"][data-role="new"] [data-material="${material}"]`)
    await expect(cell(trained.source.jobs!.join('+')).getByRole('link')).toHaveText(`${(trained.cer! * 100).toFixed(2)}%`)
    const scores = page.getByTestId('model-scores')
    await expect(scores.getByRole('columnheader', { name: 'All test pages' })).toBeVisible()
    for (const [i, id] of ids.entries()) {
      await expect(scores.getByRole('columnheader', { name: names[i] })).toBeVisible()
      const score = (trained.breakdown as { job_id: string; cer: number }[]).find((r) => r.job_id === id)!.cer
      await expect(cell(id).getByRole('link')).toHaveText(`${(score * 100).toFixed(2)}%`)
    }
  })

  test('a finished run charts its test-set score against the base model', async ({ page }) => {
    const trainName = uniqueName('Testchart train')
    const validName = uniqueName('Testchart valid')
    const testName = uniqueName('Testchart held out')
    const trainJob = await seedCompletedJob(trainName, 1)
    const validJob = await seedCompletedJob(validName, 1)
    const testJob = await seedDistinctPagesJob(testName, 1, 110, TEST_SCAN_WIDTH)
    await markLinesChecked(trainJob, 3)
    await markLinesChecked(validJob, 2)
    await markLinesChecked(testJob, 2)
    await markTestPages(testJob)

    const start = async (name: string, baseModelId: number | null) => {
      await createTraining({ task: 'ocr', name, dataset_job_ids: [trainJob],
                             split_strategy: 'holdout', valid_job_ids: [validJob],
                             test_job_ids: [testJob], epochs: 1, base_model_id: baseModelId })
      await page.goto('/models?tab=runs')
      const row = page.getByTestId('training-row').filter({ hasText: name })
      await expect(row.getByText('done')).toBeVisible({ timeout: 30_000 })
      const id = (await listTrainings()).find((t) => t.name === name)!.id
      const model = (await listRegistryModels()).find((m) => m.name === name)!
      // Each band only renders once its score exists, and the base model is scored after the
      // new one, so wait on every score the chart shows, not the run or the first score.
      const scored = [model.id, ...(baseModelId ? [baseModelId] : [])].sort()
      await expect
        .poll(async () => (await listEvaluations()).filter(
          (e) => e.training_id === id && e.source.jobs?.[0] === testJob && e.status === 'done')
          .map((e) => e.model_id).sort(), { timeout: 60_000 })
        .toEqual(scored)
      await row.getByTestId('training-open').click()
      return { id, model }
    }
    const pct = (cer: number) => `${(cer * 100).toFixed(2)}%`
    const testScore = async (trainingId: number, modelId: number) =>
      (await listEvaluations()).find(
        (e) => e.training_id === trainingId && e.model_id === modelId &&
          e.source.jobs?.[0] === testJob && e.status === 'done')!.cer!

    // Trained from scratch: the band carries the new model alone, because there is no
    // base whose score on this material would mean anything.
    const nameA = uniqueName('OCR testchart A')
    const first = await start(nameA, null)
    const cell = (role: string) => page.locator(`[data-testid="score-row"][data-role="${role}"] [data-material="${testJob}"]`)
    await expect(cell('new')).toContainText(pct(await testScore(first.id, first.model.id)))
    await expect(page.locator('[data-testid="score-row"][data-role="base"]')).toHaveCount(0)

    // Warm-started from it: both scores, on material neither run ever trained on, so the
    // chart answers "did it help?" where the run is read.
    const nameB = uniqueName('OCR testchart B')
    const second = await start(nameB, first.model.id)
    await expect(cell('base')).toContainText(pct(await testScore(second.id, first.model.id)))
    await expect(cell('new')).toContainText(pct(await testScore(second.id, second.model.id)))
  })

  test('a multi-dataset valid split charts per-dataset CER curves', async ({ page }) => {
    const trainName = uniqueName('Curves train')
    const validAName = uniqueName('Curves valid A')
    const validBName = uniqueName('Curves valid B')
    const trainJob = await seedCompletedJob(trainName, 1)
    const validA = await seedCompletedJob(validAName, 1)
    const validB = await seedCompletedJob(validBName, 1)
    await markLinesChecked(trainJob, 3)
    await markLinesChecked(validA, 2)
    await markLinesChecked(validB, 2)
    const modelName = uniqueName('OCR curves')
    await createTraining({ task: 'ocr', name: modelName, dataset_job_ids: [trainJob],
                           split_strategy: 'holdout', valid_job_ids: [validA, validB], epochs: 3 })

    await page.goto('/models?tab=runs')
    const run = page.getByTestId('training-row').filter({ hasText: modelName })
    await expect(run.getByText('done')).toBeVisible({ timeout: 30_000 })

    // Backend oracle: each epoch's point carries one CER per valid dataset, keyed by id.
    const trainingId = (await listTrainings()).find((t) => t.name === modelName)!.id
    const points = (await getTrainingProgress(trainingId)).points
    const last = points[points.length - 1]
    expect(Object.keys(last.cer_by_dataset ?? {}).sort()).toEqual([validA, validB].sort())

    // A run whose valid split spans two datasets gets a chart of its own for them,
    // one named line each, beside the overall curve.
    await run.getByTestId('training-open').click()
    await page.getByRole('tab', { name: 'Training' }).click()
    const overall = page.locator('[data-testid="metric-chart"][data-metric="cer"]')
    await expect(overall).toBeVisible()
    const perDataset = page.locator('[data-testid="metric-chart"][data-metric="cer_by_dataset"]')
    await expect(perDataset).toContainText(validAName)
    await expect(perDataset).toContainText(validBName)
    // A single-dataset run has no such chart, so this one is not a fixture of the page.
    await page.goto(`/models/runs/${(await listTrainings()).find((t) => t.name === modelName)!.id}?tab=curves`)
    await expect(perDataset).toHaveCount(1)
  })

  test('a run that reported no timestamps is not offered a time axis', async ({ page }) => {
    const jobId = await seedCompletedJob(uniqueName('Stamps'), 1)
    await markLinesChecked(jobId, 3)
    const stamped = uniqueName('Stamped')
    // The stub trainer omits `ts` for a run named this way, which the progress contract
    // allows - `ts` is optional and a real trainer may simply not report it.
    const plain = `${uniqueName('Unstamped')} [no-ts]`
    for (const name of [stamped, plain]) {
      await createTraining({ task: 'ocr', name, dataset_job_ids: [jobId], epochs: 3 })
    }
    await expect
      .poll(async () => (await listTrainings())
        .filter((t) => [stamped, plain].includes(t.name) && t.status === 'done').length,
            { timeout: 60_000 })
      .toBe(2)
    const runs = await listTrainings()
    const stampedId = runs.find((t) => t.name === stamped)!.id
    const plainId = runs.find((t) => t.name === plain)!.id

    // Backend oracle: the two runs really do differ in what they reported.
    expect((await getTrainingProgress(stampedId)).points.every((p) => typeof p.ts === 'number'))
      .toBe(true)
    expect((await getTrainingProgress(plainId)).points.some((p) => p.ts !== undefined))
      .toBe(false)

    // So one can be read against elapsed time and the other cannot - drawing the second
    // on a time axis would label its epoch numbers as seconds.
    const toolbar = page.getByTestId('curve-toolbar')
    await page.goto(`/models/runs/${stampedId}?tab=curves`)
    await expect(toolbar.getByRole('button', { name: 'time' })).toBeVisible()
    await page.goto(`/models/runs/${plainId}?tab=curves`)
    await expect(toolbar.getByRole('button', { name: 'epoch' })).toBeVisible()
    await expect(toolbar.getByRole('button', { name: 'time' })).toHaveCount(0)
  })

  test('a refused submit explains itself inside the dialog, not behind it', async ({ page }) => {
    const jobName = uniqueName('Vanishing data')
    const jobId = await seedCompletedJob(jobName, 1)
    await markLinesChecked(jobId, 3)

    await page.goto('/models')
    const ocrSection = taskSection(page, 'ocr')
    await ocrSection.getByTestId('train-model').click()

    // A name the registry already holds is stopped before it ever reaches the server.
    await page.getByLabel('Model name').fill(OCR_READER)
    await pickDataset(page, jobName)
    await expect(page.getByTestId('name-taken')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Next', exact: true })).toBeDisabled()

    // A server refusal the client cannot foresee - the dataset vanished after the
    // dialog loaded - lands inside the dialog instead of invisibly behind it.
    await page.getByLabel('Model name').fill(uniqueName('OCR refused'))
    await backendFetch(`/api/jobs/${jobId}`, { method: 'DELETE' })
    await startTraining(page)
    await expect(page.getByTestId('dialog-error')).toContainText(/not found/i)
  })

  test('a member manages the model their training produced, global knobs stay admin-only', async () => {
    const trainer = `trainer-${Date.now()}`
    const rival = `rival-${Date.now()}`
    seedSession('manager', trainer)
    seedSession('manager', rival)
    const mine = identity(trainer, 'manager')

    const jobId = await createJob(uniqueName('Members data'), 1, undefined, mine)
    await waitForJobStatus(jobId, 'done')
    await markLinesChecked(jobId, 3)
    const modelName = uniqueName('Members model')
    await createTraining({ task: 'ocr', name: modelName, dataset_job_ids: [jobId], target: 'local' }, mine)

    // The registered model carries the training's owner.
    await expect
      .poll(async () => (await listRegistryModels()).find((m) => m.name === modelName), { timeout: 30_000 })
      .toMatchObject({ owner: trainer })
    const model = (await listRegistryModels()).find((m) => m.name === modelName)!

    // The owner polishes name and notes; the exact values come back from the API.
    const renamed = `${modelName} v2`
    const patched = await backendFetch(`/api/models/${model.id}`, {
      method: 'PATCH',
      headers: { ...mine, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: renamed, notes: 'my best run' }),
    })
    expect(patched).toMatchObject({ name: renamed, notes: 'my best run', owner: trainer })

    // Global knobs and other people's models answer 403, not silent no-ops.
    await expect(backendFetch(`/api/models/${model.id}`, {
      method: 'PATCH',
      headers: { ...mine, 'Content-Type': 'application/json' },
      body: JSON.stringify({ is_default: true }),
    })).rejects.toThrow(/403/)
    await expect(backendFetch(`/api/models/${model.id}`, {
      method: 'PATCH',
      headers: { ...identity(rival, 'manager'), 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'hijacked' }),
    })).rejects.toThrow(/403/)

    // The owner can retire their own model.
    const archived = await backendFetch(`/api/models/${model.id}`, {
      method: 'PATCH',
      headers: { ...mine, 'Content-Type': 'application/json' },
      body: JSON.stringify({ archived: true }),
    })
    expect(archived).toMatchObject({ archived: true, name: renamed })
  })

  test('the cluster target is admin-only, in the dialog and in the API', async ({ page, browser }) => {
    const openTrainDialog = async (p: typeof page) => {
      await p.goto('/models')
      const ocr = taskSection(p, 'ocr')
      await ocr.getByTestId('train-model').click()
      return p.getByRole('radio', { name: 'Cluster (SLURM)' })
    }
    await expect(await openTrainDialog(page)).toBeVisible()

    const username = `local-only-${Date.now()}`
    const context = await browser.newContext()
    await useSession(context, seedSession('member', username))
    // Grant local training only, leaving cluster off.
    await page.goto('/admin')
    const userRow = page.getByTestId('user-row').filter({ hasText: username })
    await userRow.locator('[data-testid="permission-cell"][data-cap="train.local"]').click()
    await expect(userRow.locator('[data-testid="permission-cell"][data-cap="train.local"]')).toBeChecked()
    const memberPage = await context.newPage()
    await expect(await openTrainDialog(memberPage)).toHaveCount(0)
    // Local training stays available to them, so an empty dialog cannot pass this.
    await expect(memberPage.getByRole('button', { name: 'Next', exact: true })).toBeVisible()

    const jobId = await createJob(uniqueName('Cluster attempt'), 1, undefined, identity(username, 'manager'))
    await waitForJobStatus(jobId, 'done')
    await expect(createTraining(
      { task: 'ocr', name: uniqueName('Sneaky'), dataset_job_ids: [jobId], target: 'slurm' },
      identity(username, 'manager'),
    )).rejects.toThrow(/403/)
    await context.close()
  })

  // README: "a layout or lines run has no language model to fit", and the form's last
  // step is the only one that says Train.
  test('only an OCR run offers to fit a language model, and the form says Next before Train', async ({ page }) => {
    await page.goto('/models/train?task=ocr')
    await expect(page.getByTestId('build-lm')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Next', exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Train', exact: true })).toHaveCount(0)

    await page.goto('/models/train?task=lines')
    await expect(page.getByLabel('Model name')).toBeVisible()
    await expect(page.getByTestId('build-lm')).toHaveCount(0)

    const jobId = await seedCompletedJob(uniqueName('Lines with LM'), 1)
    await expect(createTraining({ task: 'lines', name: uniqueName('Lines with LM'), target: 'local',
                                  dataset_job_ids: [jobId], build_lm: true }))
      .rejects.toThrow(/400 .*a language model is only fitted for an OCR run/)
  })

  test('a base that reads with its own decoder says what a fitted language model is for',
    async ({ page }) => {
      const reader = importStubModel('ocr', uniqueName('Token reader'), 'stub-misread')
      const tuned = importStubModel('ocr', uniqueName('Tuned token reader'), 'stub-misread')
      const plain = importStubModel('ocr', uniqueName('Plain reader'), 'stub-misread')
      setModelColumn(reader, 'decoder', 'token')
      // A fine-tune reports no decoder until it is loaded; it reads with its base's.
      setModelColumn(tuned, 'trained_from', reader)

      await page.goto('/models/train?task=ocr')
      const box = page.getByTestId('build-lm')
      const hint = page.getByTestId('build-lm-hint')
      for (const base of [reader, tuned]) {
        await page.getByLabel('Base model').selectOption(String(base))
        await expect(box).not.toBeChecked()
        await expect(hint).toHaveText('This model reads with its own decoder, which does not use a language '
          + 'model. A fitted one only changes the beam and rescored readings.')
      }
      await page.getByLabel('Base model').selectOption(String(plain))
      await expect(hint).toHaveText('The shipped one is built from every corpus at once, which costs accuracy '
        + "on a hand it was not built for. Beam search then uses this run's own text instead.")
    })

  test('a cluster run starts on the card its backend prefers, until one is picked', async ({ page }) => {
    // The options are served with a preference: the stub backend declares none, and the
    // preference is the backend's to state, read from its resources by the options route.
    let preferred: string | null = 'l40s'
    await page.route('**/api/trainings/options**', async (route) => {
      const real = await (await route.fetch()).json()
      await route.fulfill({ json: { ...real, preferred_gpu: preferred } })
    })
    await page.goto('/models')
    await taskSection(page, 'ocr').getByTestId('train-model').click()
    await page.getByRole('radio', { name: 'Cluster (SLURM)' }).check()
    await page.getByRole('button', { name: /Advanced options/ }).click()

    await expect(page.getByLabel('GPU type')).toHaveValue('l40s')

    await page.getByLabel('GPU type').selectOption('h200')
    preferred = 'l40s'
    await page.getByLabel('Base model').selectOption({ index: 0 })
    await expect(page.getByLabel('GPU type')).toHaveValue('h200')
  })

  test('without a preference a cluster run starts on the first card the deployment lists', async ({ page }) => {
    await page.route('**/api/trainings/options**', async (route) => {
      const real = await (await route.fetch()).json()
      await route.fulfill({ json: { ...real, preferred_gpu: null } })
    })
    await page.goto('/models')
    await taskSection(page, 'ocr').getByTestId('train-model').click()
    await page.getByRole('radio', { name: 'Cluster (SLURM)' }).check()
    await page.getByRole('button', { name: /Advanced options/ }).click()

    await expect(page.getByLabel('GPU type')).toHaveValue('rtx6000bb')
  })

  test('an admin can grant a member the cluster, and the grant reaches the backend',
    async ({ page, browser }) => {
      const username = `cluster-grant-${Date.now()}`
      const context = await browser.newContext()
      await useSession(context, seedSession('member', username))
      const memberPage = await context.newPage()

      const openTrainDialog = async (p: typeof page) => {
        await p.goto('/models')
        const ocr = taskSection(p, 'ocr')
        await ocr.getByTestId('train-model').click()
        return p.getByRole('radio', { name: 'Cluster (SLURM)' })
      }

      // A Member starts with no hardware: training is there to see, and says why it is not theirs.
      await memberPage.goto('/models')
      const train = taskSection(memberPage, 'ocr').getByTestId('train-model')
      await expect(train).toBeDisabled()
      await expect(train).toHaveAttribute('title', 'An admin has not granted you any hardware to train on')

      await page.goto('/admin')
      // The accounts table, not the permissions grid below it - both carry a row per
      // person, and the grants live on the first.
      const row = page.getByTestId('user-row').filter({ hasText: username })
      await expect(row).toHaveCount(1)
      // click, not check: the box is controlled and only flips once the PATCH resolves,
      // so check() would see it snap back and fail before the grant ever landed.
      await row.locator('[data-testid="permission-cell"][data-cap="train.cluster"]').click()
      // Backend-state oracle: what the member's own session is offered, resolved through
      // nginx and /validate rather than read back off the page that just set it.
      await expect.poll(async () => {
        const response = await memberPage.request.get('/api/trainings')
        return (await response.json()).targets.slurm
      }).toBe(true)
      await expect(row.locator('[data-testid="permission-cell"][data-cap="train.cluster"]')).toBeChecked()

      // The grant travels as a proxy header, so only a real request through nginx proves it.
      const clusterRadio = await openTrainDialog(memberPage)
      await expect(clusterRadio).toBeVisible()
      await expect(memberPage.getByTestId('cluster-experimental')).toHaveText('highly experimental')
      // Unlocking stays with admins: they hold the second factor.
      await expect(memberPage.getByRole('button', { name: 'Connect to cluster' })).toHaveCount(0)

      const jobId = await createJob(uniqueName('Granted'), 1, undefined, identity(username, 'member'))
      await waitForJobStatus(jobId, 'done')
      // Through their own session, so nginx resolves the grant into the header the
      // backend reads - posting straight at the backend would carry no grant at all.
      const submitted = await memberPage.request.post('/api/trainings', {
        data: { task: 'ocr', name: uniqueName('Granted'), dataset_job_ids: [jobId],
                target: 'slurm', gpu_type: 'rtx6000bb', gpu_count: 2 },
      })
      // Past the gate: it stops on the dataset having nothing reviewed, not on access.
      expect(submitted.status()).toBe(400)
      expect((await submitted.json()).detail).toContain('no checked material')
      await context.close()
    })
})

test.describe('Scenario: picking datasets by project', () => {
  test('the training dialog groups datasets the way the Jobs page does', async ({ page }) => {
    const groupName = uniqueName('Kurrent')
    const group = await createGroup(groupName)
    const inGroupA = uniqueName('Grouped A')
    const inGroupB = uniqueName('Grouped B')
    const loose = uniqueName('Loose set')
    const jobA = await seedCompletedJob(inGroupA, 1)
    const jobB = await seedCompletedJob(inGroupB, 1)
    const jobC = await seedCompletedJob(loose, 1)
    await markLinesChecked(jobA, 2)
    await markLinesChecked(jobB, 3)
    await markLinesChecked(jobC, 2)
    await moveJobToGroup(jobA, group.id)
    await moveJobToGroup(jobB, group.id)

    await page.goto('/models')
    const ocr = taskSection(page, 'ocr')
    await ocr.getByTestId('train-model').click()

    const section = page.locator(`[data-testid="dataset-group"][data-group="${groupName}"]`)
    await expect(section).toHaveCount(1)
    // A group with no pick starts folded, its datasets a click away.
    const header = section.getByRole('button', { name: groupName })
    await expect(header).toHaveAttribute('aria-expanded', 'false')
    await expect(section.getByTestId('dataset-option')).toHaveCount(0)
    await header.click()
    await expect(header).toHaveAttribute('aria-expanded', 'true')
    // The group holds its own two and neither of the loose ones.
    await expect(section.getByTestId('dataset-option').filter({ hasText: inGroupA })).toHaveCount(1)
    await expect(section.getByTestId('dataset-option').filter({ hasText: inGroupB })).toHaveCount(1)
    await expect(section.getByTestId('dataset-option').filter({ hasText: loose })).toHaveCount(0)
    // And the loose one is listed under its creator's Sandbox, so nothing is dropped.
    const sandbox = page.locator(`[data-testid="dataset-group"][data-group="${SEEDER_SANDBOX}"]`)
    await sandbox.getByRole('button', { name: SEEDER_SANDBOX }).click()
    await expect(sandbox.getByTestId('dataset-option').filter({ hasText: loose })).toHaveCount(1)

    // Add all takes the whole project in one click, and nothing outside it.
    await expect(section.getByText('0/2', { exact: true })).toBeVisible()
    await section.getByRole('button', { name: 'Add all' }).click()
    await expect(section.getByText('2/2', { exact: true })).toBeVisible()
    await expect(page.getByText('5 checked lines selected')).toBeVisible()

    await section.getByRole('button', { name: 'Clear' }).click()
    await expect(section.getByText('0/2', { exact: true })).toBeVisible()
  })

  // README: the picker "searches by name, leaves out a dataset with nothing to use, folds
  // a group until it holds a pick, and lists the picks above it".
  test('a dataset is found by searching, picked into a chip, and one with nothing to use is left out', async ({ page }) => {
    const groupName = uniqueName('Search project')
    const group = await createGroup(groupName)
    const usable = uniqueName('Searchable set')
    const empty = uniqueName('Searchable empty')
    const usableJob = await seedCompletedJob(usable, 1)
    const emptyJob = await seedCompletedJob(empty, 1)
    await markLinesChecked(usableJob, 4)
    await moveJobToGroup(usableJob, group.id)
    await moveJobToGroup(emptyJob, group.id)

    await page.goto('/models/train?task=ocr')
    const section = page.locator(`[data-testid="dataset-group"][data-group="${groupName}"]`)
    await expect(section.getByText('0/1', { exact: true })).toBeVisible()

    const option = await datasetOption(page, usable)
    await expect(option.getByText('4', { exact: true })).toBeVisible()
    await option.getByRole('checkbox').check()
    await expect(page.getByText('4 checked lines selected')).toBeVisible()
    const chip = page.getByTestId('dataset-pick').filter({ hasText: usable })
    await expect(chip).toHaveCount(1)
    await expect(section.getByText('1/1', { exact: true })).toBeVisible()

    // The empty one is never listed, so a search for it finds nothing.
    await page.getByRole('searchbox', { name: 'Search datasets' }).fill(empty)
    await expect(page.getByTestId('dataset-option')).toHaveCount(0)
    await expect(page.getByText('No dataset matches.')).toBeVisible()
    await expect(page.getByTestId('datasets-hidden')).toContainText('hidden: nothing to use')

    // Cleared, the search leaves the group open on its pick.
    await page.getByRole('searchbox', { name: 'Search datasets' }).fill('')
    await expect(section.getByTestId('dataset-option').filter({ hasText: usable })).toHaveCount(1)
    await chip.getByRole('button', { name: `Remove ${usable}` }).click()
    await expect(page.getByTestId('dataset-pick')).toHaveCount(0)
    await expect(page.getByText('0 checked lines selected')).toBeVisible()
  })

  test('the dialog asks for its counts in a body, not in the URL', async ({ page }) => {
    // Opening the dialog previews every dataset there is at once. While those ids rode
    // in the query string the request line outgrew the proxy's 8k limit at 627 datasets,
    // and the 414 left the picker without counts, with every checkbox disabled.
    const name = uniqueName('Counted')
    const jobId = await seedCompletedJob(name, 1)
    await markLinesChecked(jobId, 6)

    const previews: { method: string, query: string }[] = []
    page.on('request', (req) => {
      const url = new URL(req.url())
      if (url.pathname === '/api/trainings/preview') {
        previews.push({ method: req.method(), query: url.search })
      }
    })

    await page.goto('/models')
    const ocr = taskSection(page, 'ocr')
    await ocr.getByTestId('train-model').click()

    const dataset = await datasetOption(page, name)
    await expect(dataset.getByText('6', { exact: true })).toBeVisible()
    await expect(dataset.getByRole('checkbox')).toBeEnabled()
    await dataset.getByRole('checkbox').check()
    await expect(page.getByText('6 checked lines selected')).toBeVisible()

    expect(previews).toEqual([{ method: 'POST', query: '' }])
  })
})

test.describe('Scenario: bringing an archived model back', () => {
  test('an archived model is listed apart and Unarchive returns it to the pickers', async ({ page }) => {
    const jobId = await seedCompletedJob(uniqueName('Unarchive source'), 1)
    await markLinesChecked(jobId, 3)
    const modelName = uniqueName('Retired then back')
    // A fine-tune, so its family has live versions to stay beside once it is archived.
    const builtin = (await listRegistryModels()).find((m) => m.task === 'ocr' && m.source === 'backend')!
    await createTraining({ task: 'ocr', name: modelName, dataset_job_ids: [jobId], target: 'local', epochs: 1,
                           base_model_id: builtin.id })
    await expect
      .poll(async () => (await listRegistryModels()).find((m) => m.name === modelName), { timeout: 30_000 })
      .toMatchObject({ name: modelName })
    const modelId = (await listRegistryModels()).find((m) => m.name === modelName)!.id

    await page.goto('/models')
    const row = await versionRow(page, 'ocr', modelId)
    await expect(row).toBeVisible()
    await expect(row.getByTestId('version-tag')).toHaveCount(0)
    await row.getByTestId('version-open').click()
    await expect(page).toHaveURL(new RegExp(`/models/${modelId}$`))
    await page.getByTestId('archive-model').click()
    await expect.poll(async () => (await listRegistryModels(true)).find((m) => m.id === modelId))
      .toMatchObject({ archived: true })

    // Archived, it stays on its family's graph - faded and tagged - unless hidden.
    await page.goto('/models')
    const archivedRow = await versionRow(page, 'ocr', modelId)
    await expect(archivedRow.getByTestId('version-tag')).toHaveText('ARCHIVED')
    await page.getByTestId('hide-archived').check()
    await expect(archivedRow).toHaveCount(0)
    await page.getByTestId('hide-archived').uncheck()
    await expect(archivedRow).toBeVisible()

    await archivedRow.getByTestId('version-open').click()
    await expect(page.getByTestId('archive-model')).toHaveText('Unarchive')
    await page.getByTestId('archive-model').click()
    await expect(page.getByTestId('archive-model')).toHaveText('Archive')
    await expect.poll(async () => (await listRegistryModels()).find((m) => m.id === modelId))
      .toMatchObject({ archived: false, is_default: false })

    await page.goto('/models/train?task=ocr')
    await expect(page.getByLabel('Base model').locator('option', { hasText: `Fine-tune ${modelName}` }))
      .toHaveAttribute('value', String(modelId))
  })
})

test.describe('Scenario: what a run page reports', () => {
  test('Trained on counts the training split, and the validation set beside it', async ({ page }) => {
    const trainJob = await seedDistinctPagesJob(uniqueName('Counted train'), 2)
    await markLinesChecked(trainJob, 12)
    const holdout = await seedCompletedJob(uniqueName('Counted holdout'), 1)
    await markLinesChecked(holdout, 3)
    const name = uniqueName('Counted run')
    await createTraining({
      task: 'ocr', name, dataset_job_ids: [trainJob], target: 'local', epochs: 1,
      split_strategy: 'holdout', valid_job_ids: [holdout],
    })
    await expect
      .poll(async () => (await listTrainings()).find((t) => t.name === name), { timeout: 30_000 })
      .toMatchObject({ status: 'done', snapshot_counts: { train: 12, val: 3 } })
    const runId = (await listTrainings()).find((t) => t.name === name)!.id

    await page.goto(`/models/runs/${runId}`)
    const count = (jobId: string, column: string) =>
      page.locator(`[data-testid="trained-on-row"][data-job="${jobId}"] [data-column="${column}"]`)
    await expect(count(trainJob, 'train')).toHaveText('12')
    await expect(count(holdout, 'val')).toHaveText('3')
  })

  // README: "says how the language model it was asked to build went: "building" until the
  // build ends, then "built" or "failed", or "not built" for a run that ended before it got
  // that far."
  test('the settings say how the language model build went, or that it never got that far', async ({ page }) => {
    // The stub OCR trainer builds the language model a run asks for, and fails it for a run
    // named [lm-fails]; a cluster submit with no session open fails at its reachability
    // probe, before the build.
    test.setTimeout(180_000)
    const jobId = await seedCompletedJob(uniqueName('LM source'), 1)
    await markLinesChecked(jobId, 3)
    const withLm = uniqueName('LM asked')
    const failing = uniqueName('LM asked [lm-fails]')
    const withoutLm = uniqueName('LM not asked')
    const neverReached = uniqueName('LM never reached')
    await createTraining({ task: 'ocr', name: withLm, dataset_job_ids: [jobId], target: 'local', epochs: 1, build_lm: true })
    await createTraining({ task: 'ocr', name: failing, dataset_job_ids: [jobId], target: 'local', epochs: 1, build_lm: true })
    await createTraining({ task: 'ocr', name: withoutLm, dataset_job_ids: [jobId], target: 'local', epochs: 1 })
    await backendFetch('/api/slurm/settings', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ cluster_user: 'dev_hpc' }),
    })
    await createTraining({
      task: 'ocr', name: neverReached, dataset_job_ids: [jobId], target: 'slurm',
      gpu_type: 'h200', gpu_count: 1, slurm_account: 'p_e2e', build_lm: true,
    })
    for (const [runName, status, build_lm, lm_build] of [
      [withLm, 'done', true, 'built'], [failing, 'done', true, 'failed'], [withoutLm, 'done', false, null],
      [neverReached, 'error', true, null],
    ] as const) {
      await expect
        .poll(async () => (await listTrainings()).find((t) => t.name === runName), { timeout: 90_000 })
        .toMatchObject({ status, build_lm, lm_build })
    }

    const languageModel = (p: typeof page) => p.getByTestId('run-settings')
      .locator('[data-setting="language model"]').getByRole('definition')
    for (const [runName, shown] of [
      [withLm, 'built'], [failing, 'failed'], [withoutLm, 'no'], [neverReached, 'not built'],
    ] as const) {
      await page.goto(`/models/runs/${(await listTrainings()).find((t) => t.name === runName)!.id}?tab=settings`)
      await expect(languageModel(page)).toHaveText(shown)
    }
  })
})

test.describe('Scenario: a line run read on its test datasets', () => {
  // The stub backend cuts every task as OCR, so a finished lines run's metrics are served:
  // what the page draws from them is the subject here. The scoring itself is the SDK's
  // after_training, covered by its own tests.
  test('the base and the trained model are set side by side, overall and per dataset', async ({ page }) => {
    const runId = await cancelledRun('Test-set run')
    const scored = (f1: number, a: number) => ({
      metric: 'F1', overall: { F1: f1, precision: f1, recall: f1, pages: 3, instances: 30 },
      by_dataset: { 'ds-a': { F1: a, precision: a, recall: a, pages: 3, instances: 30 } },
    })
    await page.route('**/api/trainings', async (route) => {
      const real = await (await route.fetch()).json()
      real.trainings = real.trainings.map((t: { id: number }) => t.id !== runId ? t : {
        ...t, task: 'lines', status: 'done',
        metrics: { evaluation: scored(0.9, 0.9), test_evaluation: { trained: scored(0.8125, 0.8125), base: scored(0.75, 0.75) } },
      })
      await route.fulfill({ json: real })
    })

    await page.goto(`/models/runs/${runId}`)

    const table = page.getByTestId('test-evaluation')
    const overall = table.locator('tr[data-dataset="overall"]')
    await expect(overall.locator('[data-score="base"]')).toHaveText('75.00%')
    await expect(overall.locator('[data-score="trained"]')).toHaveText('81.25%')
    await expect(overall.locator('[data-score="change"]')).toHaveText('+6.25 pt')
    await expect(table.locator('tr[data-dataset="ds-a"]')).toHaveCount(1)
    await expect(page.getByTestId('final-evaluation')).toBeVisible()
  })
})

test.describe('Scenario: a family of fine-tunes', () => {
  test('two fine-tunes of one model fork on the graph, and the family can be named', async ({ page }) => {
    const jobId = await seedCompletedJob(uniqueName('Family source'), 1)
    await markLinesChecked(jobId, 3)
    const run = async (name: string, base: number | null) => {
      await createTraining({ task: 'ocr', name, dataset_job_ids: [jobId], target: 'local', epochs: 1,
                             base_model_id: base })
      await expect.poll(async () => (await listRegistryModels()).find((m) => m.name === name)?.id,
                        { timeout: 60_000 }).toBeGreaterThan(0)
      return (await listRegistryModels()).find((m) => m.name === name)!.id
    }
    const rootName = uniqueName('Scratch root')
    const root = await run(rootName, null)
    const first = await run(uniqueName('Ledger ft'), root)
    const second = await run(uniqueName('Letters ft'), root)

    await page.goto('/models')
    const family = taskSection(page, 'ocr').locator(`[data-testid="model-family"][data-root="${root}"]`)
    await expect(family.getByTestId('family-name')).toHaveText(rootName)
    await expect(family.getByTestId('family-count')).toHaveText('3 versions')
    await expect(family.getByTestId('family-toggle')).toHaveAttribute('aria-expanded', 'false')
    await expect(family.getByTestId('version-row')).toHaveCount(0)
    await family.getByTestId('family-toggle').click()

    // Newest on top, the root alone on the main line, each fine-tune on a branch of its own.
    await expect(family.getByTestId('version-row')).toHaveCount(3)
    expect(await family.getByTestId('version-row').evaluateAll((rows) => rows.map((r) => r.getAttribute('data-version'))))
      .toEqual([`m${second}`, `m${first}`, `m${root}`])
    expect(await family.getByTestId('graph-dot').evaluateAll((dots) =>
      Object.fromEntries(dots.map((d) => [d.getAttribute('data-version'), d.getAttribute('data-lane')]))))
      .toEqual({ [`m${second}`]: '1', [`m${first}`]: '2', [`m${root}`]: '0' })
    expect(await family.getByTestId('graph-branch').evaluateAll((lines) =>
      Object.fromEntries(lines.map((l) => [l.getAttribute('data-version'), l.getAttribute('data-kind')]))))
      .toEqual({ [`m${second}`]: 'fork', [`m${first}`]: 'fork' })

    // Hovering a version lights its way back to the root and leaves the sibling fork out.
    await family.locator(`[data-testid="version-row"][data-version="m${second}"]`).hover()
    await expect(family.locator('[data-testid="version-row"][data-on-path="true"]')).toHaveCount(2)
    expect(await family.locator('[data-testid="version-row"][data-on-path="true"]').evaluateAll((rows) =>
      rows.map((r) => r.getAttribute('data-version')))).toEqual([`m${second}`, `m${root}`])
    await expect(family.locator(`[data-testid="version-row"][data-version="m${first}"]`))
      .toHaveAttribute('data-on-path', 'false')
    await expect(family.getByTestId('graph-path')).toHaveCount(1)
    await expect(family.getByTestId('graph-path')).toHaveAttribute('data-version', `m${second}`)
    await expect(family.locator('[data-testid="graph-dot"][data-hovered]')).toHaveAttribute('data-version', `m${second}`)
    await expect(family.locator(`[data-testid="graph-dot"][data-version="m${root}"]`)).not.toHaveAttribute('data-hovered')
    await page.mouse.move(0, 0)
    await expect(family.getByTestId('graph-path')).toHaveCount(0)
    await expect(family.locator(`[data-testid="version-row"][data-version="m${first}"]`))
      .not.toHaveAttribute('data-on-path')

    // The family is named on its root, and the list follows.
    await family.locator(`[data-testid="version-row"][data-version="m${root}"]`).getByTestId('version-open').click()
    await expect(page).toHaveURL(new RegExp(`/models/${root}$`))
    await page.getByRole('button', { name: 'Edit', exact: true }).click()
    await page.getByLabel('Family name').fill('Scratch Kurrent')
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await expect.poll(async () => (await listRegistryModels()).find((m) => m.id === root)?.family_name)
      .toBe('Scratch Kurrent')
    await page.goto('/models')
    await expect(family.getByTestId('family-name')).toHaveText('Scratch Kurrent')

    // A fine-tune's page has no family name to give.
    await page.goto(`/models/${first}`)
    await page.getByRole('button', { name: 'Edit', exact: true }).click()
    await expect(page.getByLabel('Description')).toBeVisible()
    await expect(page.getByLabel('Family name')).toHaveCount(0)
  })
})
