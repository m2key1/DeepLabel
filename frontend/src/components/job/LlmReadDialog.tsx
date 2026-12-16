import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import {
  getLlmPrompt, getLlmReadPreview, listLlmReferences, listUsableLlmModels, setJobLlmSettings,
  startLlmRead, type LlmModel, type LlmReadPreview, type LlmReference, type LlmReferenceList,
} from '../../api'
import { KeptOutModels, keptOut } from './DataUseSwitches'
import { Modal, modalBtn, modalPrimaryBtn } from '../Modal'
import { LlmReferences } from '../llm/LlmReferences'
import { PromptEditor } from '../llm/PromptEditor'
import { VisibilityBadge } from '../llm/VisibilityBadge'
import { Button } from '../ui/Button'
import { Input } from '../ui/Field'
import { Hint } from '../ui/Hint'
import { DocumentRead } from '../corpus/DocumentRead'
import { Segmented } from '../ui/Segmented'


const SEEN_HINT =
  'Every page is sent with this wording and these pictures. Pick "Dataset\'s prompt" to use '
  + 'wording shared across this dataset, or "Your prompt" to run with your personal default '
  + 'from Settings without overwriting the dataset\'s.'
const AGREE_HINT =
  'Readings are compared after normalising Unicode, whitespace, quotes and dashes, and '
  + 'models are counted rather than answers. A line that enough of them read the same way is '
  + 'filled in - never over a correction or a check of yours. Marking those lines reviewed '
  + 'records them as settled by models, so a training run can leave them out. Deep OCR is '
  + 'left out of the count by default: on a dataset you are training it on, letting it '
  + 'confirm its own targets approves exactly the mistakes it already makes. Counting it in '
  + 'is for a dataset read with a checkpoint that has nothing to do with what you are '
  + 'training, and it only ever votes on a line a model has read too.'

function Section({ title, hint, summary, open, onToggle, testId, children }: {
  title: string
  hint: string
  summary?: ReactNode
  open?: boolean
  onToggle?: () => void
  testId: string
  children: ReactNode
}) {
  const collapsible = onToggle !== undefined
  return (
    <section className="mb-3 rounded border border-line">
      <div className="flex items-center gap-1 pr-1.5">
        {collapsible ? (
          <button
            type="button"
            onClick={onToggle}
            aria-expanded={open}
            data-testid={testId}
            className="flex min-w-0 flex-1 items-center gap-2 px-2 py-1.5 text-left"
          >
            <span aria-hidden className="text-xs text-ink-subtle">
              {open ? '▾' : '▸'}
            </span>
            <span className="text-sm font-medium">{title}</span>
            <span className="ml-auto truncate text-xs text-ink-muted">
              {summary}
            </span>
          </button>
        ) : (
          <span data-testid={testId} className="flex-1 px-2 py-1.5 text-sm font-medium">
            {title}
          </span>
        )}
        <Hint about={title} text={hint} />
      </div>
      {(!collapsible || open) && (
        <div className="border-t border-line px-2 py-2">{children}</div>
      )}
    </section>
  )
}

interface LlmReadDialogProps {
  jobId: string
  /** Pages ticked in the table. Absent reads the dataset. */
  pageIds?: number[]
  /** How many pages the dataset holds, for the offer to read all of them instead. */
  pageCount?: number
  selected: number[]
  consensusMin: number
  autocheck: boolean
  /** Whether Deep OCR's own reading counts towards the agreement above. */
  consensusWithOcr: boolean
  /** The dataset's own wording, which replaces the personal default. Empty uses yours. */
  prompt: string
  /** Which prompt scope this dataset ran with last ('dataset' | 'user'). */
  promptSource?: 'dataset' | 'user'
  /** The dataset keeps its pages from LLM providers outside the house: only models on a
   *  connection an admin marked self-hosted may read them. */
  keptInHouse: boolean
  onClose: () => void
  /** What the run actually took on - nothing queued is a real outcome, not a failure. */
  onStarted: (outcome: { queued: number; reused: number }) => void
  onError: (message: string) => void
  /** The dataset has documents cut onto its pages, which the pages can be read against. */
  withDocuments?: boolean
}

type ReadMode = 'pages' | 'documents'
type PromptChoice = 'dataset' | 'user'

export function LlmReadDialog({
  jobId, pageIds, pageCount, selected, consensusMin, autocheck, consensusWithOcr, prompt,
  promptSource = 'dataset', keptInHouse, onClose, onStarted, onError, withDocuments = false,
}: LlmReadDialogProps) {
  const [mode, setMode] = useState<ReadMode>('pages')
  const [models, setModels] = useState<(LlmModel & { shared: boolean; self_hosted: boolean })[]>([])
  const [chosen, setChosen] = useState<number[]>(selected)
  const [preview, setPreview] = useState<LlmReadPreview | null>(null)
  const [minAgree, setMinAgree] = useState(consensusMin)
  const [autoCheck, setAutoCheck] = useState(autocheck)
  const [withOcr, setWithOcr] = useState(consensusWithOcr)
  const [sourceChoice, setSourceChoice] = useState<PromptChoice>(promptSource)
  const [ownPrompt, setOwnPrompt] = useState(prompt)
  // Whether the wording was changed here. What this dialog was handed is the dataset as
  // the page last read it, which may predate the prompt saved by the previous read - and
  // sending that back would erase the wording rather than leave it alone.
  const [promptEdited, setPromptEdited] = useState(false)
  const [inherited, setInherited] = useState<string | null>(null)
  const [userPictures, setUserPictures] = useState<LlmReference[]>([])
  const [datasetPictures, setDatasetPictures] = useState<LlmReference[]>([])
  const [picturesLoaded, setPicturesLoaded] = useState(false)
  const [picturesSummary, setPicturesSummary] = useState({ count: 0, inherited: false })
  const [refresh, setRefresh] = useState(false)
  const [busy, setBusy] = useState(false)
  // Open on arrival when this dataset has wording of its own or explicitly chose 'user'.
  const [showSeen, setShowSeen] = useState(() => Boolean(prompt.trim()) || promptSource === 'user')
  // A selection is an offer, not a cage: it can be dropped here without closing the dialog
  // and clearing the table's ticks.
  const [scope, setScope] = useState<number[] | undefined>(pageIds)

  useEffect(() => {
    listUsableLlmModels().then((r) => {
      setModels(r.models)
      setChosen((held) => held.filter((id) => r.models.some((m) => m.id === id && !keptOut(keptInHouse, m))))
    }).catch((e: Error) => onError(e.message))
    getLlmPrompt().then((r) => setInherited(r.prompt || r.default)).catch(() => setInherited(''))
    listLlmReferences().then((r) => setUserPictures(r.inherited ? [] : r.references)).catch(() => undefined)
    listLlmReferences(jobId)
      .then((r) => {
        setDatasetPictures(r.inherited ? [] : r.references)
        setPicturesSummary({ count: r.references.length, inherited: r.inherited })
      })
      .catch(() => undefined)
      .finally(() => setPicturesLoaded(true))
    // onError is stable enough for a dialog that lives as long as one decision.
  }, [jobId, keptInHouse, onError])

  const scopeKey = scope?.join(',')
  useEffect(() => {
    const pages = scopeKey === undefined
      ? undefined
      : scopeKey.split(',').filter(Boolean).map(Number)
    let live = true
    getLlmReadPreview(jobId, chosen, pages, sourceChoice)
      .then((next) => { if (live) setPreview(next) })
      .catch((e: Error) => { if (live) onError(e.message) })
    return () => { live = false }
  }, [jobId, chosen, scopeKey, sourceChoice, onError])

  const offered = models.filter((m) => !keptOut(keptInHouse, m))
  const toggle = (id: number) =>
    setChosen((current) => (current.includes(id) ? current.filter((c) => c !== id) : [...current, id]))

  const onReferencesChanged = useCallback((listing: LlmReferenceList) => {
    setDatasetPictures(listing.inherited ? [] : listing.references)
    setPicturesSummary((held) =>
      held.count === listing.references.length && held.inherited === listing.inherited
        ? held
        : { count: listing.references.length, inherited: listing.inherited })
    setPicturesLoaded(true)
  }, [])

  const start = async () => {
    setBusy(true)
    try {
      const changed = {
        ...(minAgree !== consensusMin ? { llm_consensus_min: minAgree } : {}),
        ...(autoCheck !== autocheck ? { llm_autocheck: autoCheck } : {}),
        ...(withOcr !== consensusWithOcr ? { llm_consensus_with_ocr: withOcr } : {}),
        ...(promptEdited ? { llm_prompt: ownPrompt } : {}),
        ...(sourceChoice !== promptSource ? { llm_prompt_source: sourceChoice } : {}),
      }
      if (Object.keys(changed).length > 0) await setJobLlmSettings(jobId, changed)
      const outcome = await startLlmRead(jobId, chosen, refresh, scope, sourceChoice)
      onClose()
      onStarted(outcome)
    } catch (e) {
      onError((e as Error).message)
      setBusy(false)
    }
  }

  // Seed value for the always-open dataset prompt editor: if the dataset has no wording of
  // its own yet, start from the runner's usual wording (with any dataset images placed in front).
  const seededDatasetPrompt = inherited !== null
    ? (datasetPictures.length > 0
      ? `${datasetPictures.map((p) => `{{image:${p.id}}}`).join('')}\n${inherited}`
      : inherited)
    : ''
  const editorValue = promptEdited ? ownPrompt : (ownPrompt || seededDatasetPrompt)

  const reused = preview?.models.reduce((sum, m) => sum + m.reused, 0) ?? 0
  const seenSummary = sourceChoice === 'user'
    ? [
      'your prompt',
      userPictures.length === 0
        ? 'the page only'
        : `${userPictures.length} image${userPictures.length === 1 ? '' : 's'} of yours`,
    ].join(' · ')
    : [
      ownPrompt.trim() ? 'its own prompt' : 'your usual prompt',
      picturesSummary.count === 0
        ? 'the page only'
        : `${picturesSummary.count} image${picturesSummary.count === 1 ? '' : 's'}${picturesSummary.inherited ? ' of yours' : ''}`,
    ].join(' · ')

  const settingLabel = 'flex cursor-pointer items-center gap-2'
  const settingBox = 'cursor-pointer accent-accent'

  const modes = withDocuments && (
    <Segmented<ReadMode> value={mode} onChange={setMode} className="mb-3 w-fit" options={[
      { value: 'pages', label: 'The pages on their own' },
      { value: 'documents', label: 'Against the documents', title: 'Each page with the stretch of its document the cut put on it' },
    ]} />
  )
  if (mode === 'documents') {
    return (
      // The read and its wording were laid out for a page of their own; a narrow panel
      // wraps their headings and buttons.
      <Modal title="Transcribe the pages with language models" width="lg" onClose={onClose}>
        {modes}
        <DocumentRead jobId={jobId} onError={onError} />
        <div className="mt-4 flex justify-end border-t border-line pt-3">
          <button onClick={onClose} className={modalBtn}>Close</button>
        </div>
      </Modal>
    )
  }

  return (
    <Modal title="Transcribe the pages with language models" width="lg" onClose={onClose}>
      {modes}
      {models.length === 0 ? (
        <p className="mb-3 text-sm text-ink-muted" data-testid="llm-none-configured">
          No models set up. Add an endpoint under Settings.
        </p>
      ) : (
        <div className="mb-3 space-y-1" data-testid="llm-model-picker">
          {offered.map((model) => (
            <label key={model.id} data-testid="llm-pick" data-label={model.label}
                   className="flex cursor-pointer items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={chosen.includes(model.id)}
                onChange={() => toggle(model.id)}
                className="cursor-pointer accent-accent"
              />
              <span className="min-w-0 truncate">{model.label}</span>
              {/* The provider's own id, when the label is not already it. */}
              {model.model !== model.label && (
                <code className="min-w-0 truncate text-xs text-ink-muted">
                  {model.model}
                </code>
              )}
              <VisibilityBadge shared={model.shared} className="ml-auto shrink-0" />
            </label>
          ))}
          <KeptOutModels names={models.filter((m) => keptOut(keptInHouse, m)).map((m) => m.label)} />
        </div>
      )}

      {/* Always said, not only when pages are ticked: what a run is about to cover is the
          one thing a person needs to read before paying for it. */}
      <p data-testid="llm-scope" className="mb-3 text-sm text-ink-muted">
        {scope ? (
          <>
            Transcribing {scope.length} selected page{scope.length === 1 ? '' : 's'}
            {pageCount ? ` of ${pageCount}` : ''}.{' '}
            <button data-testid="llm-scope-all" onClick={() => setScope(undefined)}
                    className="text-accent-ink underline hover:no-underline">
              Transcribe the whole dataset instead
            </button>
          </>
        ) : (
          <>
            Transcribing {pageCount ? `all ${pageCount} pages` : 'every page'} of this dataset.
            Tick pages in the table to transcribe only those.
          </>
        )}
      </p>

      <Section title="What they see" hint={SEEN_HINT} summary={seenSummary} testId="llm-what-they-see"
               open={showSeen} onToggle={() => setShowSeen((v) => !v)}>
        <div className="mb-2 flex flex-wrap items-center gap-2">
          <div data-testid="llm-prompt-choice">
            <Segmented<PromptChoice>
              value={sourceChoice}
              onChange={(next) => { setSourceChoice(next); setRefresh(false) }}
              options={[
                { value: 'dataset', label: "Dataset's prompt" },
                { value: 'user', label: 'Your prompt' },
              ]}
            />
          </div>
          {sourceChoice === 'dataset' && ownPrompt.trim() && (
            <Button size="xs" variant="ghost"
                    onClick={() => { setOwnPrompt(''); setPromptEdited(true) }}
                    data-testid="dataset-prompt-clear">
              Back to usual
            </Button>
          )}
        </div>

        {sourceChoice === 'dataset' ? (
          <div className="space-y-2.5">
            {inherited !== null && picturesLoaded && (
              <PromptEditor
                value={editorValue}
                onChange={(next) => {
                  const isBackToSeed = !ownPrompt.trim() && next.trim() === seededDatasetPrompt.trim()
                  setOwnPrompt(isBackToSeed ? '' : next)
                  setPromptEdited(true)
                }}
                pictures={datasetPictures}
                label="Prompt for this dataset"
                testId="dataset-prompt"
              />
            )}
            <p className="text-xs text-ink-muted">
              A model is sent this text with placed pictures in place, then any remaining pictures,
              then the page.
            </p>
            <LlmReferences
              jobId={jobId}
              canEdit
              label="Dataset images"
              onError={onError}
              onChanged={onReferencesChanged}
            />
          </div>
        ) : (
          <div className="space-y-2">
            {inherited !== null && (
              <PromptEditor
                value={inherited}
                pictures={userPictures}
                label="Your personal prompt"
                testId="user-prompt-preview"
                readOnly
              />
            )}
            <p className="text-xs text-ink-muted">
              Uses your personal prompt and images without changing the dataset&apos;s own wording.{' '}
              <Link to="/settings?section=llm" className="text-accent-ink underline hover:no-underline">
                Edit in Settings
              </Link>
            </p>
          </div>
        )}
      </Section>

      <Section title="When they agree" hint={AGREE_HINT} testId="llm-when-they-agree">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm text-ink-muted">
          <label className="flex items-center gap-2">
            <Input
              type="number"
              min={1}
              max={10}
              value={minAgree}
              onChange={(e) => setMinAgree(Number(e.target.value))}
              aria-label="Models that must agree"
              data-testid="llm-consensus-min"
              className="w-14"
            />
            must agree
          </label>
          <label className={settingLabel}>
            <input
              type="checkbox"
              checked={withOcr}
              onChange={(e) => setWithOcr(e.target.checked)}
              data-testid="llm-consensus-with-ocr"
              className={settingBox}
            />
            Count Deep OCR as one of them
          </label>
          <label className={settingLabel}>
            <input
              type="checkbox"
              checked={autoCheck}
              onChange={(e) => setAutoCheck(e.target.checked)}
              data-testid="llm-autocheck"
              className={settingBox}
            />
            Mark settled lines reviewed
          </label>
        </div>
      </Section>

      {preview && preview.stale_prompt > 0 && (
        <label className="mb-3 flex items-start gap-2 text-sm text-warn">
          <input
            type="checkbox"
            checked={refresh}
            onChange={(e) => setRefresh(e.target.checked)}
            data-testid="llm-refresh"
            className="mt-0.5 cursor-pointer accent-accent"
          />
          <span data-testid="llm-stale-prompt">
            {preview.stale_pages} page{preview.stale_pages === 1 ? '' : 's'} read with a
            different prompt. Read again ({preview.stale_prompt} call
            {preview.stale_prompt === 1 ? '' : 's'}).
          </span>
        </label>
      )}

      <div className="mt-4 flex items-center justify-between gap-3 border-t border-line pt-3">
        <span data-testid="llm-cost" className="min-w-0 text-xs text-ink-muted">
          {preview && `${preview.calls} call${preview.calls === 1 ? '' : 's'} over ${preview.pages} `
            + `page${preview.pages === 1 ? '' : 's'}`
            + `${reused > 0 ? `, ${reused} already read and free` : ''}.`}
        </span>
        <div className="flex shrink-0 gap-2">
          <button onClick={onClose} className={modalBtn}>Cancel</button>
          <button onClick={start} disabled={busy || chosen.length === 0} data-testid="llm-start"
                  className={modalPrimaryBtn}>
            {busy ? 'Starting…' : 'Transcribe'}
          </button>
        </div>
      </div>
    </Modal>
  )
}
