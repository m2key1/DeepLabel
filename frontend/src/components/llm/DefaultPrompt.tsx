import { useCallback, useEffect, useRef, useState } from 'react'

import { getLlmPrompt, putLlmPrompt, type LlmReference, type LlmReferenceList } from '../../api'
import { Button } from '../ui/Button'
import { cardChrome } from '../ui/Card'
import { LlmReferences } from './LlmReferences'
import { PromptEditor } from './PromptEditor'

/** The wording and the pictures a person's runs use where a dataset has none of its own. */
export function DefaultPrompt({ canEdit, onError }: { canEdit: boolean; onError: (message: string) => void }) {
  const [standard, setStandard] = useState('')
  const [personal, setPersonal] = useState('')
  // What the editor holds: the person's wording, or the standard one until they change it.
  const [wording, setWording] = useState<string | null>(null)
  const [editing, setEditing] = useState(false)
  const [saved, setSaved] = useState<'saving' | 'saved' | null>(null)
  const saveTimer = useRef<number | undefined>(undefined)
  const saves = useRef(0)
  const inFlight = useRef<Promise<unknown> | null>(null)
  const [pictures, setPictures] = useState<LlmReference[] | null>(null)

  useEffect(() => {
    getLlmPrompt()
      .then((r) => {
        setStandard(r.default)
        setPersonal(r.prompt)
        setWording(r.prompt || r.default)
      })
      .catch((e: Error) => onError(e.message))
  }, [onError])

  const onReferencesChanged = useCallback((listing: LlmReferenceList) => {
    setPictures(listing.inherited ? [] : listing.references)
    // Deleting a picture takes it out of the stored wording too; follow if nothing was typed since.
    getLlmPrompt()
      .then((r) => {
        setPersonal(r.prompt)
        setWording((cur) => (cur === null || cur === r.prompt || (!r.prompt && cur === r.default) ? cur : (r.prompt || r.default)))
      })
      .catch(() => undefined)
  }, [])

  /** Saved a moment after the typing stops. Wording that is the standard one again is stored
   *  as none, so it follows the standard wording from then on. */
  const edit = (next: string) => {
    setWording(next)
    setSaved('saving')
    window.clearTimeout(saveTimer.current)
    saveTimer.current = window.setTimeout(async () => {
      const stored = next.trim() === standard.trim() ? '' : next
      const asked = ++saves.current
      try {
        const saving = putLlmPrompt(stored)
        inFlight.current = saving
        const answer = await saving
        // An answer overtaken by later typing, or by a reset, has nothing left to say.
        if (asked !== saves.current) return
        setPersonal(answer.prompt)
        // The server trims the ends, which the editor keeps under the cursor, and drops
        // pictures that are not this person's, which it must show.
        if (answer.prompt !== stored.trim()) setWording(answer.prompt || standard)
        setSaved('saved')
      } catch (e) {
        setSaved(null)
        onError((e as Error).message)
      }
    }, 700)
  }

  const reset = async () => {
    window.clearTimeout(saveTimer.current)
    saves.current += 1
    // A save already on its way would otherwise land after the reset and undo it.
    await inFlight.current?.catch(() => undefined)
    try {
      setPersonal((await putLlmPrompt('')).prompt)
      setWording(standard)
      setSaved('saved')
    } catch (e) {
      onError((e as Error).message)
    }
  }

  return (
    <div className={cardChrome}>
      <div className="px-4 py-3">
        <div className="mb-2 flex flex-wrap items-center gap-2">
          <h3 className="text-sm font-medium">Prompt</h3>
          <span data-testid="default-prompt-state" className="text-xs text-ink-muted">
            {personal ? 'your own wording' : 'standard wording'}
          </span>
          <span data-testid="default-prompt-saved" aria-live="polite" className="text-xs text-ink-subtle">
            {saved === 'saving' ? 'Saving…' : saved === 'saved' ? 'Saved' : ''}
          </span>
          <div className="ml-auto flex items-center gap-1.5">
            {personal && (
              <Button size="xs" onClick={reset} data-testid="reset-default-prompt">Back to standard</Button>
            )}
            <Button size="xs" onClick={() => setEditing(!editing)} aria-expanded={editing}
                    disabled={wording === null || pictures === null} data-testid="edit-default-prompt">
              {editing ? 'Done' : 'Edit'}
            </Button>
          </div>
        </div>
        {wording !== null && pictures !== null && (editing ? (
          <>
            <PromptEditor value={wording} onChange={edit} pictures={pictures}
                          label="Your default prompt" testId="default-prompt" />
            <p className="mt-1 text-xs text-ink-muted">
              A model is sent this text with its placed images, then the remaining images, then the page.
            </p>
          </>
        ) : (
          <p data-testid="default-prompt-preview"
             className="line-clamp-3 whitespace-pre-line font-mono text-xs leading-relaxed text-ink-muted">
            {wording.replace(/\{\{image:\d+\}\}/g, '[image]')}
          </p>
        ))}
      </div>
      <div className="border-t border-line px-4 py-3">
        <LlmReferences label="Example images" canEdit={canEdit} onError={onError} onChanged={onReferencesChanged} />
      </div>
    </div>
  )
}
