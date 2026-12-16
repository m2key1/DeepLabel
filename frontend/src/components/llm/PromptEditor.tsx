import { useEffect, useLayoutEffect, useRef } from 'react'
import { llmReferenceImageUrl } from '../../api'
import type { LlmReference } from '../../api'

/** A picture set in the wording where it stands, as the backend reads it (llm.IMAGE_TOKEN). */
const IMAGE_TOKEN = /\{\{image:(\d+)\}\}/g
const DRAG_MIME = 'application/x-deeplabel-image'
const token = (id: number) => `{{image:${id}}}`

/** The wording as stored: the text as typed, each picture as its token. */
function serialize(node: Node): string {
  let out = ''
  node.childNodes.forEach((child) => {
    if (child.nodeType === Node.TEXT_NODE) {
      out += child.textContent ?? ''
    } else if (child instanceof HTMLElement && child.dataset.imageId) {
      out += token(Number(child.dataset.imageId))
    } else if (child.nodeName === 'BR') {
      out += '\n'
    } else if (child instanceof HTMLElement) {
      // A browser may wrap a new line in a block of its own instead of a break.
      const inner = serialize(child)
      out += (/^(DIV|P)$/.test(child.nodeName) && out && !out.endsWith('\n') ? '\n' : '') + inner
    }
  })
  return out
}

function caretRangeAtPoint(x: number, y: number): Range | null {
  const doc = document as Document & {
    caretRangeFromPoint?: (x: number, y: number) => Range | null
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null
  }
  if (doc.caretRangeFromPoint) return doc.caretRangeFromPoint(x, y)
  const pos = doc.caretPositionFromPoint?.(x, y)
  if (!pos) return null
  const range = document.createRange()
  range.setStart(pos.offsetNode, pos.offset)
  range.collapse(true)
  return range
}

/** One picture as the editor shows it: never typed into, draggable to reposition, removed
 *  as a whole by Backspace or its own x. */
function chip(
  picture: LlmReference,
  readOnly: boolean,
  onRemove: (chip: HTMLElement) => void,
  onDragStart: (chip: HTMLElement, picture: LlmReference, e: DragEvent) => void,
  onDragEnd: () => void,
): HTMLElement {
  const span = document.createElement('span')
  span.contentEditable = 'false'
  span.draggable = !readOnly
  span.dataset.imageId = String(picture.id)
  span.setAttribute('data-testid', 'prompt-picture')
  const display = picture.caption.trim() || picture.filename
  span.title = picture.caption.trim() ? `${picture.caption.trim()} (${picture.filename})` : picture.filename
  span.className = 'mx-0.5 inline-flex items-center gap-1 rounded border border-accent/40 bg-accent-wash '
    + `py-0.5 pl-0.5 pr-1 align-middle font-sans text-[11px] text-accent-ink${readOnly ? '' : ' cursor-grab'}`
  if (!readOnly) {
    span.addEventListener('dragstart', (e) => onDragStart(span, picture, e))
    span.addEventListener('dragend', onDragEnd)
  }
  const img = document.createElement('img')
  img.src = llmReferenceImageUrl(picture.id)
  img.alt = ''
  img.draggable = false
  img.className = 'h-5 w-7 rounded-sm bg-ground object-contain'
  const name = document.createElement('span')
  name.textContent = display
  name.className = 'max-w-36 truncate'
  span.append(img, name)
  if (!readOnly) {
    const remove = document.createElement('button')
    remove.type = 'button'
    remove.textContent = '×'
    remove.setAttribute('aria-label', `Take ${picture.filename} out of the prompt`)
    remove.className = 'leading-none text-ink-muted hover:text-danger'
    remove.addEventListener('mousedown', (e) => {
      e.preventDefault()
      onRemove(span)
    })
    span.append(remove)
  }
  return span
}

/** The wording a model is asked with, always open: typed into like text, with pictures
 *  placed at the cursor (or dragged into place) and sent exactly where they stand. Reports
 *  every change as the stored wording; saving is the caller's. */
export function PromptEditor({ value, onChange, pictures, label, testId, readOnly = false }: {
  value: string
  onChange?: (next: string) => void
  /** The pictures the wording may place in this scope. */
  pictures: LlmReference[]
  label: string
  testId: string
  readOnly?: boolean
}) {
  const box = useRef<HTMLDivElement>(null)
  // The wording the box last showed or reported, so an echo of a change made here does not
  // rebuild it under the cursor.
  const shown = useRef<string | null>(null)
  // The pictures the box was last built with: one gone or recaptioned updates its chip.
  const builtWith = useRef('')
  const caret = useRef<Range | null>(null)
  const draggedChip = useRef<HTMLElement | null>(null)

  const report = () => {
    if (!box.current || readOnly) return
    const next = serialize(box.current)
    shown.current = next
    onChange?.(next)
  }
  const removeChip = (element: HTMLElement) => {
    element.remove()
    report()
  }
  const startChipDrag = (element: HTMLElement, picture: LlmReference, e: DragEvent) => {
    draggedChip.current = element
    e.dataTransfer?.setData(DRAG_MIME, String(picture.id))
    if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move'
  }
  const endChipDrag = () => {
    draggedChip.current = null
  }
  const makeChip = (picture: LlmReference) =>
    chip(picture, readOnly, removeChip, startChipDrag, endChipDrag)

  useLayoutEffect(() => {
    const el = box.current
    const sig = `${readOnly ? 'ro' : 'rw'}|${pictures.map((p) => `${p.id}:${p.caption}`).join('|')}`
    if (!el || (value === shown.current && sig === builtWith.current)) return
    builtWith.current = sig
    const byId = new Map(pictures.map((p) => [p.id, p]))
    el.replaceChildren()
    let at = 0
    for (const found of value.matchAll(IMAGE_TOKEN)) {
      el.append(value.slice(at, found.index))
      const picture = byId.get(Number(found[1]))
      if (picture) el.append(makeChip(picture))
      at = found.index! + found[0].length
    }
    el.append(value.slice(at))
    shown.current = value
  // makeChip only closes over refs and onChange's latest call through report.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, pictures, readOnly])

  // Where the cursor was when the box last had it, so a picture chosen below goes there.
  useEffect(() => {
    if (readOnly) return
    const remember = () => {
      const selection = document.getSelection()
      if (selection?.rangeCount && box.current?.contains(selection.anchorNode)) {
        caret.current = selection.getRangeAt(0).cloneRange()
      }
    }
    document.addEventListener('selectionchange', remember)
    return () => document.removeEventListener('selectionchange', remember)
  }, [readOnly])

  const insert = (node: Node, explicitRange?: Range | null) => {
    const el = box.current
    if (!el || readOnly) return
    const selection = document.getSelection()!
    const live = selection.rangeCount && el.contains(selection.anchorNode) ? selection.getRangeAt(0) : null
    el.focus()
    let range = (explicitRange && el.contains(explicitRange.startContainer) ? explicitRange : null)
      ?? live
      ?? (caret.current && el.contains(caret.current.startContainer) ? caret.current : null)
    if (!range) {
      range = document.createRange()
      range.selectNodeContents(el)
      range.collapse(false)
    }
    // Avoid inserting inside an existing chip span.
    const ancestor = range.startContainer instanceof HTMLElement
      ? range.startContainer.closest('[data-image-id]')
      : range.startContainer.parentElement?.closest('[data-image-id]')
    if (ancestor && el.contains(ancestor)) {
      range = document.createRange()
      range.setStartAfter(ancestor)
      range.collapse(true)
    }
    range.deleteContents()
    range.insertNode(node)
    range.setStartAfter(node)
    range.collapse(true)
    selection.removeAllRanges()
    selection.addRange(range)
    caret.current = range.cloneRange()
    report()
  }

  /** A line break the browser makes itself: one placed by hand at the end of the text leaves
   *  the browser typing in front of it. */
  const newLine = () => {
    if (!document.execCommand('insertLineBreak')) insert(document.createTextNode('\n'))
  }

  return (
    <div>
      <div
        ref={box}
        role="textbox"
        aria-multiline="true"
        aria-readonly={readOnly || undefined}
        aria-label={label}
        data-testid={testId}
        contentEditable={!readOnly}
        suppressContentEditableWarning
        onInput={report}
        onDragOver={(e) => {
          if (readOnly || !e.dataTransfer.types.includes(DRAG_MIME)) return
          e.preventDefault()
          e.dataTransfer.dropEffect = 'move'
        }}
        onDrop={(e) => {
          if (readOnly) return
          const raw = e.dataTransfer.getData(DRAG_MIME)
          if (!raw) return
          e.preventDefault()
          const picture = pictures.find((p) => p.id === Number(raw))
          if (!picture) return
          const dropRange = caretRangeAtPoint(e.clientX, e.clientY)
          if (draggedChip.current) {
            draggedChip.current.remove()
            draggedChip.current = null
          }
          insert(makeChip(picture), dropRange)
        }}
        onKeyDown={(e) => {
          if (readOnly) return
          if (e.key === 'Enter') {
            e.preventDefault()
            newLine()
          }
        }}
        onPaste={(e) => {
          if (readOnly) return
          e.preventDefault()
          e.clipboardData.getData('text/plain').split('\n').forEach((line, i) => {
            if (i) newLine()
            if (line) document.execCommand('insertText', false, line)
          })
        }}
        className={`max-h-80 min-h-32 w-full overflow-auto whitespace-pre-wrap rounded border border-line-strong px-2 py-1.5 font-mono text-xs leading-relaxed text-ink focus:border-accent focus:outline-none ${
          readOnly ? 'bg-ground/60 text-ink-muted' : 'bg-surface'
        }`}
      />
      {!readOnly && pictures.length > 0 && (
        <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-xs text-ink-muted" data-testid="prompt-pictures">
          <span>Place at the cursor (or drag in):</span>
          {pictures.map((picture) => {
            const display = picture.caption.trim() || picture.filename
            return (
              <button
                key={picture.id}
                type="button"
                draggable
                data-testid="prompt-place-picture"
                data-name={picture.filename}
                title={`Place ${display} where the cursor is`}
                onMouseDown={(e) => e.preventDefault()}
                onDragStart={(e) => {
                  draggedChip.current = null
                  e.dataTransfer.setData(DRAG_MIME, String(picture.id))
                  e.dataTransfer.effectAllowed = 'copyMove'
                }}
                onClick={() => insert(makeChip(picture))}
                className="inline-flex cursor-grab items-center gap-1 rounded border border-line px-1 py-0.5 hover:border-accent hover:text-accent-ink"
              >
                <img src={llmReferenceImageUrl(picture.id)} alt="" draggable={false}
                     className="h-5 w-7 rounded-sm bg-ground object-contain" />
                <span className="max-w-36 truncate">{display}</span>
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}
