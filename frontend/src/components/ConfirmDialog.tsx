import { Modal, modalBtn, modalDangerBtn, modalPrimaryBtn } from './Modal'

export interface Question {
  title: string
  text: string
  action: string
  danger?: boolean
  onConfirm: () => void
}

/** The app's own way to ask before it acts. Safari on an iPhone can answer window.confirm with
 *  no by itself, without showing it. */
export function ConfirmDialog({ question, onClose }: { question: Question; onClose: () => void }) {
  return (
    <Modal title={question.title} onClose={onClose}>
      <p className="mb-4 text-sm text-ink-muted" data-testid="confirm-text">{question.text}</p>
      <div className="flex justify-end gap-2">
        <button type="button" className={modalBtn} onClick={onClose}>Cancel</button>
        <button type="button" className={question.danger ? modalDangerBtn : modalPrimaryBtn}
                data-testid="confirm-action" onClick={() => { onClose(); question.onConfirm() }}>
          {question.action}
        </button>
      </div>
    </Modal>
  )
}
