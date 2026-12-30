import type { AgreementSettings } from '../../api'
import { Input } from '../ui/Field'

const labelClass = 'flex cursor-pointer items-center gap-2'
const boxClass = 'cursor-pointer accent-accent'

/** The settings that differ from the saved ones, as the dataset takes them. */
export function changedAgreement(now: AgreementSettings, saved: AgreementSettings) {
  return {
    ...(now.minimum !== saved.minimum ? { llm_consensus_min: now.minimum } : {}),
    ...(now.autocheck !== saved.autocheck ? { llm_autocheck: now.autocheck } : {}),
    ...(now.withOcr !== saved.withOcr ? { llm_consensus_with_ocr: now.withOcr } : {}),
  }
}

export function AgreementFields({ value, onChange }: {
  value: AgreementSettings
  onChange: (value: AgreementSettings) => void
}) {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm text-ink-muted">
      <label className="flex items-center gap-2">
        <Input
          type="number"
          min={1}
          max={10}
          value={value.minimum}
          onChange={(e) => onChange({ ...value, minimum: Number(e.target.value) })}
          aria-label="Models that must agree"
          data-testid="llm-consensus-min"
          className="w-14"
        />
        must agree
      </label>
      <label className={labelClass}>
        <input
          type="checkbox"
          checked={value.withOcr}
          onChange={(e) => onChange({ ...value, withOcr: e.target.checked })}
          data-testid="llm-consensus-with-ocr"
          className={boxClass}
        />
        Count Deep OCR as one of them
      </label>
      <label className={labelClass}>
        <input
          type="checkbox"
          checked={value.autocheck}
          onChange={(e) => onChange({ ...value, autocheck: e.target.checked })}
          data-testid="llm-autocheck"
          className={boxClass}
        />
        Mark settled lines reviewed
      </label>
    </div>
  )
}
