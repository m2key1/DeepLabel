import { describe, expect, it } from 'vitest'
import type { Evaluation, RegistryModel, Training } from '../../api'
import { buildFamilies, lineage, readsWithOwnDecoder } from './families'

const model = (id: number, over: Partial<RegistryModel> = {}): RegistryModel => ({
  id, task: 'ocr', name: `m${id}`, source: 'trained', checkpoint: `/m${id}.ckpt`, trained_from: null,
  metrics: null, notes: null, is_default: false, archived: false, lm_path: null, lm_dict_path: null,
  target_height: null, max_width: null, conventions: null, decoder: null, owner: null, files: [], family_name: null, layout_template_id: null, supersedes: null, runs_on: null,
  created_at: `2026-10-${String(id).padStart(2, '0')} 10:00:00`, ...over,
})

const run = (id: number, over: Partial<Training> = {}): Training => ({
  id, task: 'ocr', name: `run ${id}`, owner: 'anna', base_model_id: null, status: 'done', model_id: null,
  created_at: `2026-10-${String(id).padStart(2, '0')} 12:00:00`, test_job_ids: [], ...over,
} as Training)

const evaluation = (id: number, modelId: number, cer: number, over: Partial<Evaluation> = {}): Evaluation => ({
  id, model_id: modelId, training_id: null, source: { jobs: ['j1'] }, decode: 'beam', status: 'done',
  error: null, cer, wer: null, line_count: 10, owner: 'anna', created_at: '2026-10-20 10:00:00', ...over,
})

const lanes = (family: ReturnType<typeof buildFamilies>[number]) =>
  Object.fromEntries(family.versions.map((v) => [v.key, v.lane]))

describe('model families', () => {
  it('groups every fine-tune under the model it descends from, newest first', () => {
    const models = [model(1, { source: 'builtin' }), model(2, { trained_from: 1 }), model(3, { trained_from: 2 }),
                    model(4)]
    const families = buildFamilies(models, [], [])

    expect(families.map((f) => f.versions.map((v) => v.key))).toEqual([['m4'], ['m3', 'm2', 'm1']])
    expect(families[1].name).toBe('m1')
  })

  it('puts a new version in the family of the model it succeeds, on one line with it', () => {
    // V1 -> V2 -> V3 by "new version of", none trained from the other; V2 also has a fine-tune.
    const models = [model(1, { name: 'DeepOCR V1', family_name: 'DeepOCR' }), model(2, { supersedes: 1 }),
                    model(3, { supersedes: 2, is_default: true }), model(4, { trained_from: 2 })]
    const families = buildFamilies(models, [], [])

    expect(families).toHaveLength(1)
    expect(families[0].name).toBe('DeepOCR')
    expect(lanes(families[0])).toEqual({ m4: 1, m3: 0, m2: 0, m1: 0 })
    expect(families[0].versions.map((v) => [v.key, v.parentKey, v.succeeds])).toEqual([
      ['m3', 'm2', true], ['m4', 'm2', false], ['m2', 'm1', true], ['m1', null, false]])
    expect(lineage(families[0].versions, 'm3').map((v) => v.key)).toEqual(['m3', 'm2', 'm1'])
  })

  it('draws a new version above the model it replaces even when it is the older of the two', () => {
    // The demo's DeepOCR (#3, the 3rd) is the new version of DeepOCR grouped (#19, the 19th),
    // and a fine-tune of #19 came on the 20th.
    const models = [model(19), model(3, { supersedes: 19 }), model(20, { trained_from: 19 })]
    const [family] = buildFamilies(models, [], [])

    const order = family.versions.map((v) => v.key)
    expect(order).toEqual(['m3', 'm20', 'm19'])
    expect(family.versions.every((v) => !v.parentKey || order.indexOf(v.key) < order.indexOf(v.parentKey)))
      .toBe(true)
    expect(lanes(family)).toEqual({ m20: 1, m3: 0, m19: 0 })
  })

  it('lists a newer version with all it carries above an older one, whatever the dates', () => {
    // v1 (#30) registered after v2 (#3) and fine-tuned last (#31, #32); v2 fine-tuned earlier
    // (#4, then #5 from #4, then a run from #5).
    const models = [model(30), model(3, { supersedes: 30 }), model(31, { trained_from: 30 }),
                    model(32, { trained_from: 30 }), model(4, { trained_from: 3 }), model(5, { trained_from: 4 })]
    const [family] = buildFamilies(models, [run(6, { base_model_id: 5, status: 'running' })], [])

    expect(family.versions.map((v) => v.key)).toEqual(['r6', 'm5', 'm4', 'm3', 'm32', 'm31', 'm30'])
    expect(lanes(family)).toEqual({ r6: 1, m5: 1, m4: 1, m3: 0, m32: 1, m31: 2, m30: 0 })
  })

  it('keeps the versions on the main line when a fine-tune came later', () => {
    const models = [model(1), model(2, { supersedes: 1, is_default: true }), model(3, { supersedes: 2 }),
                    model(4, { trained_from: 2 })]
    const [family] = buildFamilies(models, [], [])

    expect(lanes(family)).toEqual({ m4: 1, m3: 0, m2: 0, m1: 0 })
  })

  it('takes the name a family was given over its root model name', () => {
    const [family] = buildFamilies([model(1, { family_name: 'DeepOCR' }), model(2, { trained_from: 1 })], [], [])
    expect(family.name).toBe('DeepOCR')
  })

  it('gives each line of fine-tunes its own lane off the root, the default among them', () => {
    // 1 -> 2 -> 4 -> 5 follows each newest fine-tune; 2 -> 3 (default) -> 7 and 3 -> 6 fork
    // from it, each on the next lane free over the rows it spans.
    const models = [model(1), model(2, { trained_from: 1 }), model(3, { trained_from: 2, is_default: true }),
                    model(4, { trained_from: 2 }), model(5, { trained_from: 4 }), model(6, { trained_from: 3 }),
                    model(7, { trained_from: 3 })]
    const [family] = buildFamilies(models, [], [])

    expect(family.lead.key).toBe('m3')
    expect(lanes(family)).toEqual({ m7: 2, m6: 3, m5: 1, m4: 1, m3: 2, m2: 1, m1: 0 })
  })

  it('reuses a lane once the fork on it has rejoined its parent', () => {
    const models = [model(1, { is_default: true }), model(2, { trained_from: 1 }), model(3, { supersedes: 1 }),
                    model(4, { trained_from: 3 })]
    const [family] = buildFamilies(models, [], [])

    // m2 forks from m1 below m3; m4 forks from m3 above it, on the lane m2 has left.
    expect(lanes(family)).toEqual({ m4: 1, m3: 0, m2: 1, m1: 0 })
  })

  it('keeps a fine-tune of the newest version off the main column', () => {
    const models = [model(1), model(2, { supersedes: 1, is_default: true }), model(3, { trained_from: 2 })]
    const [family] = buildFamilies(models, [], [])

    expect(lanes(family)).toEqual({ m3: 1, m2: 0, m1: 0 })
  })

  it('keeps a fine-tuned default on its branch, the versions on the main column', () => {
    const models = [model(1), model(2, { trained_from: 1, is_default: true }), model(3, { supersedes: 1 })]
    const [family] = buildFamilies(models, [], [])

    expect(lanes(family)).toEqual({ m3: 0, m2: 1, m1: 0 })
    expect(family.lead.key).toBe('m2')
    expect(family.versions.filter((v) => v.isDefault).map((v) => v.key)).toEqual(['m2'])
  })

  it('hangs a new version trained from a fine-tune on the version it follows', () => {
    const models = [model(1), model(2, { supersedes: 1 }), model(3, { trained_from: 2 }),
                    model(4, { trained_from: 3, supersedes: 2 })]
    const [family] = buildFamilies(models, [], [])

    expect(family.versions.map((v) => [v.key, v.parentKey, v.succeeds])).toEqual([
      ['m4', 'm2', true], ['m3', 'm2', false], ['m2', 'm1', true], ['m1', null, false]])
    expect(lanes(family)).toEqual({ m4: 0, m3: 1, m2: 0, m1: 0 })
  })

  it('carries a fine-tune\'s branch on with the new version of it', () => {
    const models = [model(1), model(2, { trained_from: 1 }), model(3, { supersedes: 2 })]
    const [family] = buildFamilies(models, [], [])

    expect(lanes(family)).toEqual({ m3: 1, m2: 1, m1: 0 })
  })

  it('branches a run in progress off the newest version', () => {
    const models = [model(1), model(2, { supersedes: 1, is_default: true })]
    const [family] = buildFamilies(models, [run(5, { base_model_id: 2, status: 'running' })], [])

    expect(lanes(family)).toEqual({ r5: 1, m2: 0, m1: 0 })
  })

  it('scores a version by its own test set, else its valid split, and says which', () => {
    const models = [model(1, { is_default: true }), model(2, { trained_from: 1 }), model(3, { trained_from: 1 })]
    const trainings = [run(2, { model_id: 2, base_model_id: 1 }), run(3, { model_id: 3, base_model_id: 1 })]
    const evaluations = [
      evaluation(1, 2, 0.031, { training_id: 2 }),
      evaluation(2, 2, 0.05, { training_id: 2, decode: 'greedy' }),
      evaluation(3, 3, 0.042, { source: { snapshot: 3 }, training_id: 3 }),
      evaluation(4, 1, 0.062, { training_id: 2 }),
    ]
    const [family] = buildFamilies(models, trainings, evaluations)
    const score = (key: string) => family.versions.find((v) => v.key === key)!.score

    expect(score('m2')).toMatchObject({ value: 0.031, kind: 'test' })
    expect(score('m3')).toMatchObject({ value: 0.042, kind: 'valid' })
    expect(score('m1')).toMatchObject({ value: 0.062, kind: 'eval' })
    expect(family.best?.value).toBe(0.031)
  })

  it('scores a version in the mode Automatic reads it with, falling back to beam for older runs', () => {
    const models = [model(1, { is_default: true }), model(2, { trained_from: 1 }), model(3, { trained_from: 1 })]
    const trainings = [run(2, { model_id: 2, base_model_id: 1 }), run(3, { model_id: 3, base_model_id: 1 })]
    const evaluations = [
      evaluation(1, 2, 0.031, { training_id: 2, decode: 'beam' }),
      evaluation(2, 2, 0.044, { training_id: 2, decode: 'rescored' }),
      evaluation(3, 2, 0.052, { training_id: 2, decode: 'greedy' }),
      evaluation(4, 3, 0.061, { training_id: 3, decode: 'decoder' }),
      evaluation(5, 3, 0.07, { training_id: 3, decode: 'rescored' }),
      evaluation(6, 1, 0.09, { training_id: 2, decode: 'beam' }),
    ]
    const [family] = buildFamilies(models, trainings, evaluations)
    const score = (key: string) => family.versions.find((v) => v.key === key)!.score

    expect(score('m2')).toMatchObject({ value: 0.044, kind: 'test' })
    expect(score('m3')).toMatchObject({ value: 0.061, kind: 'test' })
    expect(score('m1')).toMatchObject({ value: 0.09, kind: 'eval' })
  })

  it('ranks families by their best score, the unscored after them newest first', () => {
    const models = [model(1), model(2), model(3), model(4)]
    const evaluations = [evaluation(1, 1, 0.08), evaluation(2, 2, 0.03)]
    const families = buildFamilies(models, [], evaluations)

    expect(families.map((f) => f.root.id)).toEqual([2, 1, 4, 3])
  })

  it('puts running and failed runs where they fork from', () => {
    const models = [model(1, { is_default: true })]
    const trainings = [run(5, { base_model_id: 1, status: 'running' }), run(6, { base_model_id: 1, status: 'error' }),
                       run(7, { base_model_id: 1, status: 'cancelled' })]
    const [family] = buildFamilies(models, trainings, [])

    expect(family.versions.map((v) => [v.key, v.state, v.ref])).toEqual(
      [['r6', 'failed', 'run 6'], ['r5', 'running', 'run 5'], ['m1', 'model', '#1']])
  })

  it('hides only the archived versions nothing live descends from', () => {
    const models = [model(1, { is_default: true }), model(2, { trained_from: 1, archived: true }),
                    model(3, { trained_from: 2 }), model(4, { trained_from: 1, archived: true })]
    const [family] = buildFamilies(models, [], [], true)

    expect(family.versions.map((v) => v.key)).toEqual(['m3', 'm2', 'm1'])
    expect(family.archived).toBe(false)
  })

  it('a family of archived versions only is archived', () => {
    const families = buildFamilies([model(1, { is_default: true }), model(2, { archived: true })], [], [])
    expect(families.map((f) => [f.root.id, f.archived])).toEqual([[2, true], [1, false]])
  })

  it('traces a version back to the root through its own fork only', () => {
    const models = [model(1), model(2, { trained_from: 1 }), model(3, { trained_from: 2 }),
                    model(4, { trained_from: 2 }), model(5, { trained_from: 1 })]
    const [family] = buildFamilies(models, [run(6, { base_model_id: 4, status: 'error' })], [])

    expect(lineage(family.versions, 'r6').map((v) => v.key)).toEqual(['r6', 'm4', 'm2', 'm1'])
    expect(lineage(family.versions, 'm5').map((v) => v.key)).toEqual(['m5', 'm1'])
    expect(lineage(family.versions, 'gone')).toEqual([])
  })
})

describe('readsWithOwnDecoder', () => {
  const reader = model(1, { decoder: 'token' })
  const tuned = model(2, { trained_from: 1 })
  const tunedAgain = model(3, { trained_from: 2 })
  const plain = model(4, { decoder: 'char' })
  const unknown = model(5)
  const models = [reader, tuned, tunedAgain, plain, unknown]

  it('a model reporting a token decoder reads with it, and so does every fine-tune not yet loaded', () => {
    expect([reader, tuned, tunedAgain].map((m) => readsWithOwnDecoder(m, models))).toEqual([true, true, true])
  })

  it('a character decoder, a model nothing is known of, and no model at all do not', () => {
    expect([plain, unknown, undefined].map((m) => readsWithOwnDecoder(m, models))).toEqual([false, false, false])
  })

  it('a fine-tune that has reported its own decoder is taken at its word', () => {
    expect(readsWithOwnDecoder(model(6, { trained_from: 1, decoder: 'char' }), models)).toBe(false)
  })
})
