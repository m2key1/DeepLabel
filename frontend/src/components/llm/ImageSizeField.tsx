import { useId, useState } from 'react'

import { Input } from '../ui/Field'
import { IMAGE_SIZES, imageSizeName } from './imageSizes'

/** The longer side of the page as a model is sent it: one of the usual sizes, or any other. */
export function ImageSizeField({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const name = useId()
  const [custom, setCustom] = useState(!imageSizeName(Number(value)))
  const options = [
    ...IMAGE_SIZES.map(({ label, edge }) => ({
      label, detail: `${edge} px`, checked: !custom && Number(value) === edge,
      choose: () => {
        setCustom(false)
        onChange(String(edge))
      },
    })),
    { label: 'Custom', detail: '256 to 6000', checked: custom, choose: () => setCustom(true) },
  ]

  return (
    <fieldset data-testid="llm-model-size">
      <legend className="mb-1 text-xs font-medium text-ink">Image size</legend>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {options.map((option) => (
          <label key={option.label}
                 className={`relative cursor-pointer rounded border px-2.5 py-1.5 text-xs has-focus-visible:ring-2 has-focus-visible:ring-accent ${
                   option.checked
                     ? 'border-accent bg-accent-wash text-accent-ink'
                     : 'border-line-strong text-ink-muted hover:border-accent'}`}>
            <input type="radio" name={name} checked={option.checked} onChange={option.choose}
                   className="absolute inset-0 m-0 h-full w-full cursor-pointer opacity-0" />
            <span className="block font-medium">{option.label}</span>{' '}
            <span className="block">{option.detail}</span>
          </label>
        ))}
      </div>
      {custom && (
        <label className="mt-2 flex items-center gap-2 text-xs text-ink-muted">
          Longer side in pixels
          <Input value={value} onChange={(e) => onChange(e.target.value)} type="number" min={256} max={6000}
                 required data-testid="llm-model-edge" className="w-24" />
        </label>
      )}
      <p className="mt-1.5 text-xs text-ink-muted">
        The longer side of the page as it is sent. Larger keeps small print readable, but usually
        takes longer and costs more.
      </p>
    </fieldset>
  )
}
