import { useState, type FormEvent, type ReactNode } from 'react'

import { Modal } from '../Modal'
import { Button } from '../ui/Button'

/** A dialog that saves: it closes once the save has landed, and otherwise says why not. */
export function LlmFormDialog({ title, action, disabled = false, onSave, onClose, children }: {
  title: string
  action: string
  disabled?: boolean
  onSave: () => Promise<unknown>
  onClose: () => void
  children: ReactNode
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      await onSave()
      onClose()
    } catch (reason) {
      setError((reason as Error).message)
      setBusy(false)
    }
  }

  return (
    <Modal title={title} onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        {children}
        {error && <p role="alert" className="text-sm text-danger" data-testid="llm-dialog-error">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button size="md" variant="ghost" onClick={onClose}>Cancel</Button>
          <Button size="md" variant="primary" type="submit" disabled={busy || disabled} data-testid="llm-save">
            {busy ? 'Saving…' : action}
          </Button>
        </div>
      </form>
    </Modal>
  )
}

export function DialogField({ label, detail, help, children }: {
  label: string
  detail?: string
  help?: ReactNode
  children: ReactNode
}) {
  return (
    <div>
      <label className="block text-xs">
        <span className="font-medium text-ink">{label}</span>
        {detail && <span className="text-ink-subtle"> {detail}</span>}
        <span className="mt-1 block">{children}</span>
      </label>
      {help && <p className="mt-1 text-xs text-ink-muted">{help}</p>}
    </div>
  )
}
