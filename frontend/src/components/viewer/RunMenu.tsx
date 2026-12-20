import { Fragment, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  getLlmReadPreview, getPageLlmReadings, getPageRunCosts, type LlmReadPreview,
  type LlmReadingsOnFile, type PagePhase, type PageRunCosts,
} from '../../api'
import { CaretIcon, PlayIcon } from '../icons'
import { Button } from '../ui/Button'
import { Check } from '../ui/Field'
import { popoverChrome } from '../ui/Card'
import { menuTrigger, useDismiss, useHangingBelow } from '../ui/menu'
import { plural } from '../../util'

const menuItem =
  'block w-full px-2.5 py-1.5 text-left text-xs hover:bg-raised disabled:opacity-40 ' +
  'disabled:hover:bg-transparent'

/** What each phase would replace, said before it is queued. Detection is destructive by
 *  nature - it cannot know which of the boxes it is about to draw is the one you fixed -
 *  so the number goes on the button rather than in a dialog after the fact. */
function describe(phase: PagePhase, costs: PageRunCosts, replaceSettled: boolean): string {
  if (phase === 'layout') {
    const { elements, lines } = costs.layout
    if (elements === 0) return lines === 0 ? 'nothing detected here yet' : `replaces ${plural(lines, 'line')}`
    return `replaces ${plural(elements, 'box', 'boxes')} and ${plural(lines, 'line')}`
  }
  if (phase === 'lines') {
    const { lines, settled } = costs.lines
    if (lines === 0) return 'no lines here yet'
    return settled > 0 && !replaceSettled
      ? `replaces ${lines - settled}, keeps ${settled} drawn or checked`
      : `replaces ${plural(lines, 'line')}`
  }
  const { unchecked, checked } = costs.ocr
  if (unchecked === 0) return checked > 0 ? 'every line is checked' : 'no lines to read'
  return checked > 0
    ? `re-reads ${unchecked}, leaves ${checked} checked`
    : `re-reads ${plural(unchecked, 'line')}`
}

const RUNNABLE: PagePhase[] = ['layout', 'lines', 'ocr']

const LABELS: Record<PagePhase, string> = {
  layout: 'Layout detection',
  lines: 'Line detection',
  ocr: 'OCR',
}

/** What sending this one page to the language models would cost, in the same voice as the
 *  phases above it. Nothing to ask is a state of its own: the same page under the same
 *  wording is never paid for twice, here or on the dataset page - but the entry still opens,
 *  because picking a different model is exactly what to do about that. */
function describeRead(models: number[], preview: LlmReadPreview | null): string {
  if (models.length === 0) return 'pick the models to read this page with'
  if (!preview) return 'reading…'
  if (preview.calls === 0) return 'already read - pick another model, or change the prompt'
  return `${preview.models.filter((m) => m.calls > 0).map((m) => m.label).join(', ')}`
    + ` - ${plural(preview.calls, 'call')}`
}

interface RunMenuProps {
  pageId: number
  jobId: string
  /** The models this dataset reads with. The entry opens whether or not there are any -
   *  choosing them is what the dialog behind it is for. */
  llmModelIds: number[]
  onReadPage: () => void
  /** Offered once the page has readings to remove. */
  onRemoveReadings: () => void
  /** Whether this caller may discard checked lines on layout/line detection (Manager+). */
  canDiscardChecked?: boolean
  busy: boolean
  /** `keepChecked`: line detection keeps the lines a person drew or checked. */
  onRun: (phase: PagePhase, keepChecked: boolean) => void
  onError: (message: string) => void
}

export function RunMenu({
  pageId, jobId, llmModelIds, canDiscardChecked = true, busy, onRun, onReadPage, onRemoveReadings, onError,
}: RunMenuProps) {
  const [open, setOpen] = useState(false)
  const [costs, setCosts] = useState<PageRunCosts | null>(null)
  const [replaceSettled, setReplaceSettled] = useState(false)
  const [reading, setReading] = useState<LlmReadPreview | null>(null)
  const [onFile, setOnFile] = useState<LlmReadingsOnFile[]>([])
  const models = llmModelIds.join(',')

  useEffect(() => {
    if (!open) return
    // Read when the menu opens: what a phase would replace changes with every edit made
    // since the page loaded, so the last opening's numbers are not offered meanwhile.
    let live = true
    setCosts(null)
    setReplaceSettled(false)
    getPageRunCosts(pageId)
      .then((next) => { if (live) setCosts(next) })
      .catch((e: Error) => { if (live) onError(e.message) })
    return () => { live = false }
  }, [open, pageId, onError])

  useEffect(() => {
    if (!open || !models) return
    let live = true
    setReading(null)
    getLlmReadPreview(jobId, models.split(',').map(Number), [pageId])
      .then((next) => { if (live) setReading(next) })
      .catch((e: Error) => { if (live) onError(e.message) })
    return () => { live = false }
  }, [open, jobId, pageId, models, onError])

  useEffect(() => {
    if (!open) return
    let live = true
    setOnFile([])
    getPageLlmReadings(pageId)
      .then((next) => { if (live) setOnFile(next.models) })
      .catch(() => undefined)
    return () => { live = false }
  }, [open, pageId])

  useDismiss(open, () => setOpen(false))
  const anchor = useRef<HTMLDivElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const at = useHangingBelow(open, anchor, menu)
  // Drawn at the end of the document, the menu would come last on Tab; focus goes into it,
  // after the dismiss above has noted the button to hand it back to.
  useEffect(() => {
    if (open) menu.current?.focus({ preventScroll: true })
  }, [open])
  const readings = onFile.reduce((sum, m) => sum + m.readings, 0)

  const corrections = costs?.lines.corrections ?? 0

  return (
    <div ref={anchor}>
      <Button
        size="xs"
        disabled={busy}
        data-testid="run-menu"
        {...menuTrigger(open)}
        title="Run layout detection, line detection or OCR on this page"
        onClick={(e) => {
          e.stopPropagation()
          setOpen(!open)
        }}
      >
        {busy ? 'Running…' : <><PlayIcon /> Run <CaretIcon /></>}
      </Button>
      {open && createPortal(
        <div
          ref={menu}
          tabIndex={-1}
          onClick={(e) => e.stopPropagation()}
          data-testid="run-menu-items"
          style={at}
          className={`fixed z-30 w-60 overflow-hidden ${popoverChrome} py-1 focus:outline-none`}
        >
          {RUNNABLE.map((phase) => {
            const discardsChecked = phase === 'layout' || (phase === 'lines' && replaceSettled)
            const checkedBlocked = !canDiscardChecked && discardsChecked && ((costs?.[phase]?.checked ?? 0) > 0)
            return (
              <Fragment key={phase}>
                <button
                  data-testid="run-phase"
                  data-phase={phase}
                  disabled={!costs || checkedBlocked}
                  onClick={() => {
                    setOpen(false)
                    onRun(phase, !replaceSettled)
                  }}
                  className={menuItem}
                >
                  <span className="font-medium">{LABELS[phase]}</span>
                  <span className="block text-[11px] text-ink-muted">
                    {checkedBlocked
                      ? 'contains checked lines (Manager only)'
                      : costs ? describe(phase, costs, replaceSettled) : 'reading…'}
                  </span>
                </button>
                {phase === 'lines' && (costs?.lines.settled ?? 0) > 0 && (
                  <label className="flex cursor-pointer items-center gap-2 px-2.5 pb-1.5 text-[11px] text-ink-muted">
                    <Check data-testid="run-replace-settled" checked={replaceSettled}
                           onChange={(e) => setReplaceSettled(e.target.checked)} />
                    Replace drawn and checked lines too
                  </label>
                )}
              </Fragment>
            )
          })}
          <button
            data-testid="run-llm-read"
            onClick={() => {
              setOpen(false)
              onReadPage()
            }}
            className={`${menuItem} border-t border-line`}
          >
            <span className="font-medium">Language models…</span>
            <span className="block text-[11px] text-ink-muted">
              {describeRead(llmModelIds, reading)}
            </span>
          </button>
          {readings > 0 && (
            <button
              data-testid="run-llm-remove"
              onClick={() => {
                setOpen(false)
                onRemoveReadings()
              }}
              className={`${menuItem} text-danger`}
            >
              <span className="font-medium">Remove readings…</span>
              <span className="block text-[11px] text-ink-muted">
                {plural(readings, 'reading')} by {plural(onFile.length, 'model')} on this page
              </span>
            </button>
          )}
          {corrections > 0 && (
            <p className="border-t border-line px-2.5 py-1 text-[11px] text-ink-muted">
              {plural(corrections, 'correction')} kept and re-attached afterwards.
            </p>
          )}
        </div>,
        document.body,
      )}
    </div>
  )
}
