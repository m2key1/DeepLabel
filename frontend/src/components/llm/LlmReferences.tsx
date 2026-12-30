import { useCallback, useEffect, useRef, useState } from 'react'
import {
  addLlmReference, deleteLlmReference, listLlmReferences, llmReferenceImageUrl,
  patchLlmReference, reorderLlmReferences,
} from '../../api'
import type { LlmReference, LlmReferenceList } from '../../api'
import { Button } from '../ui/Button'
import { humanBytes } from '../../util'

interface LlmReferencesProps {
  /** Omitted for the caller's own default set; given for a dataset's own. */
  jobId?: string
  canEdit: boolean
  /** Heading, for a caller that already says whose pictures these are. */
  label?: string
  onError: (message: string) => void
  /** Reports what is on show, for a caller summarising it while collapsed. */
  onSummary?: (summary: { count: number; inherited: boolean }) => void
  /** Reports the full listing whenever references are loaded, added, captioned, reordered or deleted. */
  onChanged?: (listing: LlmReferenceList) => void
}

function ReferenceCard({
  reference, index, total, canMutate, onCaption, onMove, onRemove, onDragStart, onDropOn,
}: {
  reference: LlmReference
  index: number
  total: number
  canMutate: boolean
  onCaption: (id: number, caption: string) => void
  onMove: (from: number, to: number) => void
  onRemove: (id: number) => void
  onDragStart: (index: number) => void
  onDropOn: (index: number) => void
}) {
  const [caption, setCaption] = useState(reference.caption)
  useEffect(() => { setCaption(reference.caption) }, [reference.caption])

  const commit = () => {
    const trimmed = caption.trim()
    if (trimmed !== reference.caption.trim()) onCaption(reference.id, trimmed)
  }

  return (
    <li
      data-testid="llm-reference"
      data-name={reference.filename}
      draggable={canMutate && total > 1}
      onDragStart={() => onDragStart(index)}
      onDragOver={(e) => { if (canMutate && total > 1) e.preventDefault() }}
      onDrop={(e) => {
        if (!canMutate || total <= 1) return
        e.preventDefault()
        onDropOn(index)
      }}
      title={`${reference.filename} - ${humanBytes(reference.bytes)}`}
      className="relative flex w-28 flex-col gap-1 rounded border border-line bg-surface p-1.5"
    >
      <div className="relative flex justify-center">
        <img
          src={llmReferenceImageUrl(reference.id)}
          alt={reference.filename}
          draggable={false}
          className="h-14 w-24 rounded bg-ground object-contain"
        />
        {canMutate && (
          <button
            type="button"
            data-testid="remove-llm-reference"
            aria-label={`Remove ${reference.filename}`}
            onClick={() => onRemove(reference.id)}
            className="absolute -right-2 -top-2 flex h-4 w-4 items-center justify-center rounded-full border border-line-strong bg-surface text-xs leading-none text-ink-muted hover:text-danger"
          >
            ×
          </button>
        )}
      </div>
      {canMutate ? (
        <input
          type="text"
          value={caption}
          maxLength={200}
          placeholder="Caption…"
          aria-label={`Caption for ${reference.filename}`}
          data-testid="llm-reference-caption"
          onChange={(e) => setCaption(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.currentTarget.blur() } }}
          className="w-full rounded border border-line bg-ground px-1 py-0.5 text-[11px] text-ink placeholder:text-ink-subtle focus:border-accent focus:outline-none"
        />
      ) : (
        <span className="truncate text-[11px] text-ink-muted" title={reference.caption || reference.filename}>
          {reference.caption || reference.filename}
        </span>
      )}
      {canMutate && total > 1 && (
        <div className="flex items-center justify-between text-[10px] text-ink-subtle">
          <button
            type="button"
            disabled={index === 0}
            data-testid="move-llm-reference-left"
            aria-label={`Move ${reference.filename} earlier`}
            onClick={() => onMove(index, index - 1)}
            className="rounded px-1 hover:bg-ground hover:text-ink disabled:opacity-30"
          >
            ←
          </button>
          <span>#{index + 1}</span>
          <button
            type="button"
            disabled={index === total - 1}
            data-testid="move-llm-reference-right"
            aria-label={`Move ${reference.filename} later`}
            onClick={() => onMove(index, index + 1)}
            className="rounded px-1 hover:bg-ground hover:text-ink disabled:opacity-30"
          >
            →
          </button>
        </div>
      )}
    </li>
  )
}

/** The pictures the models are shown before each page: a chart of the glyphs a corpus
 *  prints, a specimen alphabet. Sent in the order listed, so a prompt saying "the first
 *  image is a reference chart" is describing where they actually land. */
export function LlmReferences({
  jobId, canEdit, label = 'Shown to the models', onError, onSummary, onChanged,
}: LlmReferencesProps) {
  const [listing, setListing] = useState<LlmReferenceList | null>(null)
  const [busy, setBusy] = useState(false)
  const picker = useRef<HTMLInputElement>(null)
  const draggedIndex = useRef<number | null>(null)

  const refresh = useCallback(() => {
    listLlmReferences(jobId).then((next) => {
      setListing(next)
      onChanged?.(next)
    }).catch((e: Error) => onError(e.message))
  }, [jobId, onError, onChanged])

  useEffect(refresh, [refresh])

  useEffect(() => {
    if (listing) onSummary?.({ count: listing.references.length, inherited: listing.inherited })
  }, [listing, onSummary])

  const upload = async (files: FileList | null) => {
    if (!files?.length) return
    setBusy(true)
    try {
      for (const file of Array.from(files)) await addLlmReference(file, jobId)
      refresh()
    } catch (e) {
      onError((e as Error).message)
    } finally {
      setBusy(false)
      if (picker.current) picker.current.value = ''
    }
  }

  const remove = async (referenceId: number) => {
    try {
      await deleteLlmReference(referenceId)
      refresh()
    } catch (e) {
      onError((e as Error).message)
    }
  }

  const saveCaption = async (referenceId: number, caption: string) => {
    try {
      await patchLlmReference(referenceId, caption)
      refresh()
    } catch (e) {
      onError((e as Error).message)
    }
  }

  const move = async (from: number, to: number) => {
    if (!listing || from === to || to < 0 || to >= listing.references.length) return
    const ordered = [...listing.references]
    const [moved] = ordered.splice(from, 1)
    ordered.splice(to, 0, moved)
    try {
      const res = await reorderLlmReferences(ordered.map((r) => r.id), jobId)
      const next = { ...listing, references: res.references }
      setListing(next)
      onChanged?.(next)
    } catch (e) {
      onError((e as Error).message)
    }
  }

  if (!listing) return null
  const { references, inherited, limit } = listing
  const canMutate = canEdit && !inherited
  return (
    <div data-testid="llm-references" data-inherited={inherited || undefined}>
      <div className="mb-1 flex flex-wrap items-center gap-2">
        <span className={`text-sm ${jobId ? '' : 'font-medium'}`}>{label}</span>
        <span className="text-xs text-ink-muted">
          {references.length === 0
            ? 'nothing - the page only'
            : inherited
              ? `${references.length} from your default`
              : `${references.length} of ${limit}`}
        </span>
        {canEdit && (inherited || references.length < limit) && (
          <Button size="xs" className={jobId ? '' : 'ml-auto'} disabled={busy} data-testid="add-llm-reference"
                  onClick={() => picker.current?.click()}>
            {busy ? 'Adding…' : 'Add image'}
          </Button>
        )}
        <input
          ref={picker}
          type="file"
          accept="image/png,image/jpeg,image/webp,image/gif"
          multiple
          hidden
          aria-label="Reference image"
          data-testid="llm-reference-file"
          onChange={(e) => upload(e.target.files)}
        />
      </div>
      {references.length > 0 && (
        <ul className="flex flex-wrap gap-2">
          {references.map((reference, index) => (
            <ReferenceCard
              key={reference.id}
              reference={reference}
              index={index}
              total={references.length}
              canMutate={canMutate}
              onCaption={saveCaption}
              onMove={move}
              onRemove={remove}
              onDragStart={(i) => { draggedIndex.current = i }}
              onDropOn={(target) => {
                if (draggedIndex.current !== null) move(draggedIndex.current, target)
                draggedIndex.current = null
              }}
            />
          ))}
        </ul>
      )}
      {!jobId && (
        <p className="mt-1 text-xs text-ink-muted">
          Sent before every page, unless a dataset shows its own instead. Captions are sent beside
          each image.
        </p>
      )}
    </div>
  )
}
