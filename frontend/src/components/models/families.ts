import type { Evaluation, OcrDecode, RegistryModel, Training } from '../../api'
import { countsLines, isLayoutScores, scoreOf } from '../evaluation/score'

// The mode a score is shown in: what Automatic reads with - a token decoder's own reading,
// else the reranked beam - then beam, the only mode older runs scored their test sets in.
const HEADLINE_ORDER: OcrDecode[] = ['decoder', 'rescored', 'beam', 'greedy']

/** Of a model's scores on one material, the one shown for it. A line model has no
 *  decoding, so its newest stands. */
export function headlineScore(evaluations: Evaluation[]): Evaluation | undefined {
  return HEADLINE_ORDER.map((mode) => evaluations.find((ev) => ev.decode === mode)).find(Boolean)
    ?? evaluations.find((ev) => ev.decode === '')
}

export type ScoreKind = 'test' | 'valid' | 'eval' | 'training'

export const SOURCE_LABELS: Record<RegistryModel['source'], string> = {
  builtin: 'Shipped with DeepLabel',
  backend: 'Shipped with its backend',
  imported: 'Imported',
  trained: 'Trained',
}

export interface Score {
  value: number
  /** What the number is, as a short label: CER for OCR, else the trainer's own metric. */
  metric: string
  kind: ScoreKind
  lowerIsBetter: boolean
}

export type VersionState = 'model' | 'running' | 'failed'

export interface Version {
  key: string
  model: RegistryModel | null
  run: Training | null
  parentKey: string | null
  /** The parent is the model this one is the new version of, not one it was trained from. */
  succeeds: boolean
  /** The weights' short hash, or the run number for a run with no model yet. */
  ref: string
  name: string
  createdAt: string
  author: string | null
  score: Score | null
  state: VersionState
  isDefault: boolean
  archived: boolean
  /** 0 is the main line; forks take the lanes to its right. */
  lane: number
}

export interface Family {
  root: RegistryModel
  name: string
  /** Newest first with each version above its parent, as the graph draws them. */
  versions: Version[]
  /** The version a folded row stands for: the default, else the best-scoring one. */
  lead: Version
  best: Score | null
  newest: string
  archived: boolean
  holdsDefault: boolean
}

const VALID_KEYS = ['best_val_cer', 'val_cer', 'best_cer', 'cer']

/** The trainer's own validation number, for stages DeepLabel does not evaluate itself. */
function trainingScore(metrics: Record<string, unknown> | null): Score | null {
  if (!metrics) return null
  const numeric = Object.entries(metrics).filter(([, v]) => typeof v === 'number') as [string, number][]
  const cer = VALID_KEYS.map((key) => numeric.find(([k]) => k === key)).find(Boolean)
    ?? numeric.find(([k]) => /cer/i.test(k))
  if (cer) return { value: cer[1], metric: 'CER', kind: 'training', lowerIsBetter: true }
  const other = numeric.find(([k]) => /map|f1|hmean|val/i.test(k))
  return other ? { value: other[1], metric: other[0], kind: 'training', lowerIsBetter: /loss/i.test(other[0]) } : null
}

/** The test-set score - an OCR model's CER in the mode Automatic reads with, a line
 *  model's F1, a layout model's mAP50 - else the validation one, marked as such. */
export function versionScore(model: RegistryModel, run: Training | null, evaluations: Evaluation[]): Score | null {
  const scored = evaluations.filter((ev) => ev.model_id === model.id && ev.status === 'done' && scoreOf(ev) !== null)
  const score = (ev: Evaluation | undefined, kind: ScoreKind): Score | null => {
    if (!ev) return null
    if (ev.metrics && isLayoutScores(ev.metrics)) {
      return { value: scoreOf(ev)!, metric: 'mAP50', kind: ev.source.split === 'test' ? 'test' : kind, lowerIsBetter: false }
    }
    return countsLines(ev)
      ? { value: scoreOf(ev)!, metric: 'F1', kind, lowerIsBetter: false }
      : { value: ev.cer!, metric: 'CER', kind, lowerIsBetter: true }
  }
  if (run) {
    const test = headlineScore(scored.filter((ev) => ev.training_id === run.id && ev.source.jobs !== undefined))
    const valid = headlineScore(scored.filter((ev) => ev.source.snapshot === run.id))
    return score(test, 'test') ?? score(valid, 'valid') ?? trainingScore(model.metrics)
  }
  return score(headlineScore(scored), 'eval') ?? trainingScore(model.metrics)
}

export function better(a: Score | null, b: Score | null): boolean {
  if (!a) return false
  if (!b) return true
  return a.lowerIsBetter ? a.value < b.value : a.value > b.value
}

const shortHash = (model: RegistryModel) => model.files.find((f) => f.role === 'weights')?.sha256.slice(0, 7)

// Registered in the same second, the later id is the newer.
const byNewest = (a: { createdAt: string; key: string }, b: { createdAt: string; key: string }) =>
  b.createdAt.localeCompare(a.createdAt) || Number(b.key.slice(1)) - Number(a.key.slice(1))

/** Newest first, except that a version always sits above the one it descends from: a model
 *  can be named the new version of a newer one, and the line between them has to run
 *  downwards like every other. Each version ranks by the newest date on its way back to the
 *  root, and of two with the same rank the one further down the line comes first. */
function aboveParents(versions: Version[]): Version[] {
  const byKey = new Map(versions.map((v) => [v.key, v]))
  const rank = new Map<string, { at: string; depth: number }>()
  const rankOf = (v: Version, seen = new Set<string>()): { at: string; depth: number } => {
    const known = rank.get(v.key)
    if (known) return known
    const parent = v.parentKey ? byKey.get(v.parentKey) : undefined
    seen.add(v.key)
    const above = parent && !seen.has(parent.key) ? rankOf(parent, seen) : null
    const own = { at: above && above.at > v.createdAt ? above.at : v.createdAt, depth: above ? above.depth + 1 : 0 }
    rank.set(v.key, own)
    return own
  }
  return versions.slice().sort(byNewest).sort((a, b) => {
    const [x, y] = [rankOf(a), rankOf(b)]
    return y.at.localeCompare(x.at) || y.depth - x.depth
  })
}

function childrenOf(versions: Version[]): (v: Version) => Version[] {
  const children = new Map<string, Version[]>()
  for (const v of versions) {
    if (v.parentKey) children.set(v.parentKey, [...(children.get(v.parentKey) ?? []), v])
  }
  return (v) => children.get(v.key) ?? []
}

function chainFrom(start: Version, next: (v: Version) => Version | undefined): Version[] {
  const chain = [start]
  for (let at = next(start); at && !chain.includes(at); at = next(at)) chain.push(at)
  return chain
}

/** The family's own versions: the root, then the newest new version of each on down. */
function versionLine(versions: Version[], root: Version): Version[] {
  const children = childrenOf(versions)
  return chainFrom(root, (v) => children(v).filter((c) => c.succeeds).sort(byNewest)[0])
}

/** Version first, then date: each version sits right below everything that descends from it
 *  without passing a later version, and a newer version's rows come above an older one's
 *  whatever their dates. Within one version the rows keep the order they came in. */
function byVersion(versions: Version[], line: Version[]): Version[] {
  const byKey = new Map(versions.map((v) => [v.key, v]))
  const step = new Map(line.map((v, i) => [v.key, i]))
  const versionOf = (v: Version): number => {
    const seen = new Set<string>()
    for (let at: Version | undefined = v; at && !seen.has(at.key); at = at.parentKey ? byKey.get(at.parentKey) : undefined) {
      const i = step.get(at.key)
      if (i !== undefined) return i
      seen.add(at.key)
    }
    return 0
  }
  const came = new Map(versions.map((v, i) => [v.key, i]))
  return versions.slice().sort((a, b) => versionOf(b) - versionOf(a)
    || Number(step.has(a.key)) - Number(step.has(b.key))
    || came.get(a.key)! - came.get(b.key)!)
}

/** Lanes as in git log --graph: the family's own versions run straight; every fine-tune and
 *  run starts a branch along its own newest children, on the lowest lane free over the rows
 *  it spans. */
function assignLanes(versions: Version[], main: Version[]): void {
  const children = childrenOf(versions)
  const row = new Map(versions.map((v, i) => [v.key, i]))
  // On a branch too, a new version carries the line on before any fine-tune does.
  const nextOnBranch = (v: Version) => children(v).slice()
    .sort((a, b) => Number(b.succeeds) - Number(a.succeeds) || byNewest(a, b))[0]
  const placed = new Set(main.map((v) => v.key))
  main.forEach((v) => { v.lane = 0 })

  const taken: { lane: number; top: number; bottom: number }[] = []
  const queue = [...main]
  while (queue.length) {
    const parent = queue.shift()!
    const forks = children(parent).filter((c) => !placed.has(c.key)).sort(byNewest)
    for (const fork of forks) {
      const chain = chainFrom(fork, nextOnBranch).filter((v) => !placed.has(v.key))
      const top = Math.min(...chain.map((v) => row.get(v.key)!))
      const bottom = row.get(parent.key)!
      let lane = 1
      while (taken.some((t) => t.lane === lane && t.top <= bottom && top <= t.bottom)) lane++
      taken.push({ lane, top, bottom })
      for (const v of chain) {
        v.lane = lane
        placed.add(v.key)
        queue.push(v)
      }
    }
  }
}

/** A version and every one it descends from, back to the family's root, nearest first. */
export function lineage(versions: Version[], key: string): Version[] {
  const byKey = new Map(versions.map((v) => [v.key, v]))
  const path: Version[] = []
  for (let at = byKey.get(key); at && !path.includes(at); at = at.parentKey ? byKey.get(at.parentKey) : undefined) {
    path.push(at)
  }
  return path
}

/** Archived versions with nothing live descending from them; hiding the rest would leave
 *  a hole in a lineage that still runs on. */
function retiredLeaves(versions: Version[]): Set<string> {
  const live = new Set<string>()
  const byKey = new Map(versions.map((v) => [v.key, v]))
  for (const v of versions) {
    if (v.archived) continue
    for (let at: Version | undefined = v; at && !live.has(at.key); at = at.parentKey ? byKey.get(at.parentKey) : undefined) {
      live.add(at.key)
    }
  }
  return new Set(versions.filter((v) => !live.has(v.key)).map((v) => v.key))
}

export function buildFamilies(models: RegistryModel[], trainings: Training[], evaluations: Evaluation[],
                              hideArchived = false): Family[] {
  const runByModel = new Map(trainings.filter((t) => t.model_id !== null).map((t) => [t.model_id!, t]))
  const byId = new Map(models.map((m) => [m.id, m]))
  // The new version of a model continues that model's line, whatever it was trained from;
  // otherwise a model descends from the one it was trained from.
  const parentOf = (model: RegistryModel): number | null =>
    [model.supersedes, model.trained_from].find((id) => id !== null && byId.has(id)) ?? null
  const rootOf = (model: RegistryModel): RegistryModel => {
    const seen = new Set<number>()
    let current = model
    for (let up = parentOf(current); up !== null && !seen.has(current.id); up = parentOf(current)) {
      seen.add(current.id)
      current = byId.get(up)!
    }
    return current
  }

  const modelVersion = (model: RegistryModel): Version => {
    const run = runByModel.get(model.id) ?? null
    const parent = parentOf(model)
    return {
      key: `m${model.id}`,
      model,
      run,
      parentKey: parent !== null ? `m${parent}` : null,
      succeeds: parent !== null && parent === model.supersedes,
      ref: shortHash(model) ?? `#${model.id}`,
      name: model.name,
      createdAt: model.created_at,
      author: model.owner ?? (model.source === 'builtin' || model.source === 'backend' ? null : run?.owner ?? null),
      score: versionScore(model, run, evaluations),
      state: 'model',
      isDefault: model.is_default,
      archived: model.archived,
      lane: 0,
    }
  }

  const runVersion = (run: Training): Version => ({
    key: `r${run.id}`,
    model: null,
    run,
    parentKey: `m${run.base_model_id}`,
    succeeds: false,
    ref: `run ${run.id}`,
    name: run.name,
    createdAt: run.created_at,
    author: run.owner,
    score: null,
    state: run.status === 'error' ? 'failed' : 'running',
    isDefault: false,
    archived: false,
    lane: 0,
  })

  const groups = new Map<number, Version[]>()
  for (const model of models) {
    const root = rootOf(model)
    groups.set(root.id, [...(groups.get(root.id) ?? []), modelVersion(model)])
  }
  const pending = trainings.filter((t) => t.model_id === null && t.base_model_id !== null
    && byId.has(t.base_model_id) && ['queued', 'preparing', 'running', 'error'].includes(t.status))
  for (const run of pending) {
    const root = rootOf(byId.get(run.base_model_id!)!)
    groups.get(root.id)?.push(runVersion(run))
  }

  const families = [...groups.entries()].map(([rootId, all]): Family => {
    const retired = retiredLeaves(all)
    const dated = aboveParents(hideArchived && retired.size < all.length ? all.filter((v) => !retired.has(v.key)) : all)
    const line = versionLine(dated, dated.find((v) => v.key === `m${rootId}`) ?? dated[dated.length - 1])
    const versions = byVersion(dated, line)
    const modelsOnly = versions.filter((v) => v.state === 'model')
    const best = modelsOnly.reduce<Version | null>((top, v) => (better(v.score, top?.score ?? null) ? v : top), null)
    const lead = modelsOnly.find((v) => v.isDefault) ?? best ?? modelsOnly[0]
    assignLanes(versions, line)
    const root = byId.get(rootId)!
    return {
      root,
      name: root.family_name || root.name,
      versions,
      lead,
      best: best?.score ?? null,
      newest: versions.reduce((latest, v) => (v.createdAt > latest ? v.createdAt : latest), versions[0].createdAt),
      archived: all.every((v) => v.state !== 'model' || v.archived),
      holdsDefault: modelsOnly.some((v) => v.isDefault),
    }
  })

  // Best score first, then the unscored, newest first.
  return families.sort((a, b) => {
    if (a.best && b.best) return a.best.lowerIsBetter ? a.best.value - b.best.value : b.best.value - a.best.value
    if (a.best || b.best) return a.best ? -1 : 1
    return b.newest.localeCompare(a.newest)
  })
}

/** The decoder a model reads lines with. A fine-tune no run has loaded yet reports no
 *  decoder; it keeps the one it was trained from. */
export function modelDecoder(model: RegistryModel | undefined, models: RegistryModel[]): string | null {
  while (model && !model.decoder && model.trained_from !== null) {
    const from = model.trained_from
    model = models.find((m) => m.id === from)
  }
  return model?.decoder ?? null
}

/** Whether a model reads lines with a token decoder of its own. A fine-tune no run has
 *  loaded yet reports no decoder; it reads with the one it was trained from. */
export function readsWithOwnDecoder(model: RegistryModel | undefined, models: RegistryModel[]): boolean {
  return modelDecoder(model, models) === 'token'
}

/** What a dataset on Automatic reads this model with, as the backend works it out. */
export function automaticDecode(model: RegistryModel | undefined, models: RegistryModel[]): OcrDecode {
  return readsWithOwnDecoder(model, models) ? 'decoder' : 'rescored'
}
