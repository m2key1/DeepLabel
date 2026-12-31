import { comboLabel } from '../settings'

/** Says that the other shapes are only hidden, and brings them back. */
export function FocusNote({ combo, onClose }: { combo: string | undefined; onClose: () => void }) {
  return (
    <button
      data-testid="focus-note"
      title="Nothing is deleted. Click to show them again."
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.stopPropagation()
        onClose()
      }}
      className="absolute left-1/2 top-2 z-20 -translate-x-1/2 whitespace-nowrap rounded-full border border-accent bg-surface px-3 py-1 text-xs font-medium text-accent-ink shadow-lg hover:bg-accent-wash"
    >
      Other shapes hidden{combo && <span className="ml-1.5 font-mono text-ink-muted">{comboLabel(combo)}</span>}
    </button>
  )
}
