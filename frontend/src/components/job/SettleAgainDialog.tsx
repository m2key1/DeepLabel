import { useEffect, useState } from 'react'
import { getLlmSettlePreview, setJobLlmSettings, settleLlmAgain } from '../../api'
import type { AgreementSettings, LlmSettlePreview, LlmSettleResult } from '../../api'
import { Modal, modalBtn, modalPrimaryBtn } from '../Modal'
import { AgreementFields, changedAgreement } from './AgreementFields'

interface SettleAgainDialogProps {
  jobId: string
  consensusMin: number
  autocheck: boolean
  consensusWithOcr: boolean
  onClose: () => void
  onSettled: () => void
  onError: (message: string) => void
}

const lines = (n: number) => `${n} line${n === 1 ? '' : 's'}`

function wouldChange(preview: LlmSettlePreview, autocheck: boolean): string {
  if (preview.lines === 0) return 'Nothing to change: these settings already hold for every line read.'
  const ways = [
    preview.fill > 0 && `${preview.fill} would take the LLM reading${autocheck ? ' and be marked reviewed' : ''}`,
    preview.check > 0 && `${preview.check} already hold the LLM reading and would be marked reviewed`,
    preview.clear > 0 && `${preview.clear} would go back to the OCR text`,
  ].filter(Boolean)
  return `${lines(preview.lines)} would change: ${ways.join(', ')}.`
}

function changed({ filled, checked, cleared }: LlmSettleResult): string {
  const ways = [
    filled > 0 && `${lines(filled)} took the LLM reading`,
    checked > 0 && `${lines(checked)} marked reviewed`,
    cleared > 0 && `${lines(cleared)} went back to the OCR text`,
  ].filter(Boolean)
  return ways.length > 0 ? `${ways.join(', ')}.` : 'Settings saved. No line changed.'
}

/** The dataset's agreement rules in plain words, so what re-applying them means is on
 *  the screen rather than in the button's name. */
function agreementRules({ minimum, autocheck, withOcr }: AgreementSettings): string {
  const voices = withOcr ? ", Deep OCR's own reading counting as one of them" : ''
  const check = autocheck ? 'and is marked reviewed' : 'and stays unchecked for review'
  return `A line takes the language models' reading when at least ${minimum} of them read it the `
    + `same way${voices}, ${check}. A line whose agreement no longer holds goes back to its OCR text.`
}

export function SettleAgainDialog({
  jobId, consensusMin, autocheck, consensusWithOcr, onClose, onSettled, onError,
}: SettleAgainDialogProps) {
  const [saved, setSaved] = useState<AgreementSettings>(
    { minimum: consensusMin, autocheck, withOcr: consensusWithOcr })
  const [settings, setSettings] = useState(saved)
  const [preview, setPreview] = useState<LlmSettlePreview | null>(null)
  const [result, setResult] = useState<LlmSettleResult | null>(null)
  const [running, setRunning] = useState(false)
  const valid = Number.isInteger(settings.minimum) && settings.minimum >= 1 && settings.minimum <= 10
  const unsaved = changedAgreement(settings, saved)
  const isUnsaved = Object.keys(unsaved).length > 0

  useEffect(() => {
    if (!valid) return
    let live = true
    getLlmSettlePreview(jobId, settings)
      .then((next) => { if (live) setPreview(next) })
      .catch((e: Error) => { if (live) onError(e.message) })
    return () => { live = false }
  }, [jobId, settings, valid, onError])

  const change = (next: AgreementSettings) => {
    setSettings(next)
    setPreview(null)
    setResult(null)
  }

  const run = async () => {
    setRunning(true)
    try {
      if (isUnsaved) await setJobLlmSettings(jobId, unsaved)
      setSaved(settings)
      setResult(await settleLlmAgain(jobId))
      onSettled()
    } catch (e) {
      onError((e as Error).message)
    } finally {
      setRunning(false)
    }
  }

  return (
    <Modal title="Re-apply LLM agreement" onClose={onClose}>
      <fieldset disabled={running} className="mb-3 rounded border border-line px-2 py-2">
        <AgreementFields value={settings} onChange={change} />
      </fieldset>
      {valid ? (
        <p className="mb-2 text-sm text-ink" data-testid="llm-settle-again-rules">{agreementRules(settings)}</p>
      ) : (
        <p className="mb-2 text-sm text-danger">Between 1 and 10 models must agree.</p>
      )}
      <p className="mb-3 text-sm text-ink-muted">
        New readings follow these rules as they arrive. Re-applying them matches the readings
        already on file again. No model is asked, and nothing a person checked, unchecked or
        typed is touched.
      </p>
      {result ? (
        <p className="mb-3 text-sm text-ok" data-testid="llm-settle-again-result">{changed(result)}</p>
      ) : valid && (
        <p className="mb-3 text-sm" data-testid="llm-settle-again-count">
          {preview ? wouldChange(preview, settings.autocheck) : 'Counting what this would change…'}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <button onClick={onClose} className={modalBtn}>
          Close
        </button>
        <button data-testid="llm-settle-again-confirm" onClick={run}
                disabled={!valid || preview === null || (preview.lines === 0 && !isUnsaved) || result !== null || running}
                className={`${modalPrimaryBtn} disabled:opacity-40`}>
          {preview?.lines === 0 && isUnsaved ? 'Save settings' : 'Re-apply'}
        </button>
      </div>
    </Modal>
  )
}
