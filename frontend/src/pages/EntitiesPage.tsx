import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useParams, useSearchParams } from 'react-router-dom'
import {
  ApiError, countEntityMatches, createEntity, createEntityClass, deleteEntity, deleteEntityClass,
  dismissEntityMatches, entityExportUrl,
  getTranscript, getTranscriptPage, listJobEntities, listUsableLlmModels, nextOpenEntityPage,
  patchEntity, pretagPageEntities, renditionUrl, suggestEntityMatches,
  type EffectiveRole, type EntityClass, type EntitySpan, type LlmModel, type TranscriptIndexPage,
  type TranscriptLine, type TranscriptPage as TranscriptPageData,
} from '../api'
import { useAuth } from '../auth'
import { reaches } from '../lib/roles'
import { DatasetViews } from '../components/job/DatasetViews'
import { ConfirmDialog, type Question } from '../components/ConfirmDialog'
import { Modal, modalBtn } from '../components/Modal'
import { useCrumb } from '../components/NavBar'
import { ChevronIcon, UndoIcon } from '../components/icons'
import { Badge } from '../components/ui/Badge'
import { Button } from '../components/ui/Button'
import { Input } from '../components/ui/Field'
import { useIsCoarse, useIsPhone } from '../hooks/useMediaQuery'
import { Splitter } from '../components/ui/Splitter'
import { LineInk } from '../components/viewer/LineInk'
import { characters, entitySegments } from '../lib/entitySegments'
import { displayed } from '../lib/text'
import { useAutoClear } from '../messages'

interface PendingSelection {
  startLineId: number
  startOffset: number
  endLineId: number
  endOffset: number
  text: string
}

type EntityUndoOp =
  | { kind: 'create'; entity: EntitySpan }
  | { kind: 'delete'; entity: EntitySpan }
  | { kind: 'matches'; entity: EntitySpan }
  | { kind: 'patch'; id: number; before: { class_id: number; checked: boolean; needs_review: boolean }; after: { class_id: number; checked: boolean; needs_review: boolean } }

// As tall as the buttons with text beside it.
const ICON_BUTTON = 'inline-grid min-h-[26px] min-w-[26px] place-items-center pointer-coarse:min-h-9 pointer-coarse:min-w-9'

function count(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? '' : 's'}`
}

/** The page's number, to read and to type another one into. */
function PageNumber({ at, total, onGo }: { at: number; total: number; onGo: (idx: number) => void }) {
  const [typed, setTyped] = useState<string | null>(null)
  const go = () => {
    const wanted = Number.parseInt(typed ?? '', 10)
    setTyped(null)
    if (Number.isFinite(wanted)) onGo(Math.min(total, Math.max(1, wanted)) - 1)
  }
  return (
    <span className="flex items-center gap-1 tabular-nums text-ink-muted" data-testid="entities-page-counter">
      <span className="phone:hidden">Page</span>
      <Input size="xs" inputMode="numeric" aria-label="Page number" data-testid="entities-page-number"
             className="w-12 text-center" value={typed ?? String(at + 1)}
             onFocus={(e) => e.target.select()}
             onChange={(e) => setTyped(e.target.value)}
             onBlur={go}
             onKeyDown={(e) => {
               if (e.key === 'Enter') e.currentTarget.blur()
               if (e.key === 'Escape') setTyped(null)
             }} />
      / {total}
    </span>
  )
}

function lineText(line: TranscriptLine): string {
  return displayed(line.corrected_text ?? line.text ?? '')
}

function charOffsetInLine(lineEl: HTMLElement, targetNode: Node, targetOffset: number): number {
  const range = document.createRange()
  range.selectNodeContents(lineEl)
  try {
    range.setEnd(targetNode, targetOffset)
  } catch {
    return 0
  }
  // Ignore inline badge elements marked data-entity-badge when counting character offsets.
  const fragment = range.cloneContents()
  fragment.querySelectorAll('[data-entity-badge]').forEach((el) => el.remove())
  return characters(fragment.textContent ?? '').length
}

function ClassesModal({
  jobId, classes, onChanged, onRemove, onClose, onError,
}: {
  jobId: string
  classes: EntityClass[]
  onChanged: () => void
  onRemove: (cls: EntityClass) => void
  onClose: () => void
  onError: (msg: string) => void
}) {
  const [name, setName] = useState('')
  const [teiTag, setTeiTag] = useState('')
  const [bioLabel, setBioLabel] = useState('')
  const [color, setColor] = useState('#2563eb')
  const [shortcut, setShortcut] = useState('')
  const [busy, setBusy] = useState(false)
  const key = shortcut.trim().toLowerCase()
  const keyHolder = key && classes.find((c) => c.shortcut.toLowerCase() === key)

  const add = async () => {
    setBusy(true)
    try {
      await createEntityClass(jobId, {
        name: name.trim(),
        tei_tag: teiTag.trim() || name.trim(),
        bio_label: bioLabel.trim().toUpperCase(),
        color,
        shortcut: shortcut.trim().slice(0, 1),
      })
      setName('')
      setTeiTag('')
      setBioLabel('')
      setShortcut('')
      onChanged()
    } catch (e) {
      onError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal title="Entity classes for this dataset" width="lg" onClose={onClose}>
      <p className="mb-3 text-xs text-ink-muted">
        Classes are copied from the built-in TEI template and editable per dataset. Each carries a
        TEI tag for XML export and a BIO label for CoNLL/NER export.
      </p>
      <div className="mb-3 divide-y divide-line rounded border border-line">
        {classes.map((c) => (
          <div key={c.id} className="flex flex-wrap items-center gap-2 px-2.5 py-1.5 text-sm">
            <span className="h-3 w-3 shrink-0 rounded-full" style={{ backgroundColor: c.color }} />
            <span className="font-medium">{c.name}</span>
            <code className="text-xs text-ink-muted">&lt;{c.tei_tag}&gt;</code>
            <Badge>{c.bio_label}</Badge>
            {c.shortcut && <kbd className="rounded border border-line px-1 text-[11px] text-ink-subtle">{c.shortcut}</kbd>}
            <button
              type="button"
              data-testid="entity-class-remove"
              onClick={() => onRemove(c)}
              className="ml-auto text-xs text-ink-subtle hover:text-danger"
            >
              Remove
            </button>
          </div>
        ))}
      </div>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Name (e.g. currency)"
               data-testid="entity-class-new-name" className="w-40" />
        <Input value={teiTag} onChange={(e) => setTeiTag(e.target.value)} placeholder="TEI tag (optional)"
               className="w-32" />
        <Input value={bioLabel} onChange={(e) => setBioLabel(e.target.value)} placeholder="BIO (e.g. MONEY)"
               data-testid="entity-class-new-bio" className="w-32" />
        <Input value={shortcut} onChange={(e) => setShortcut(e.target.value)} placeholder="Key"
               data-testid="entity-class-new-key" aria-label="Key" aria-invalid={!!keyHolder} maxLength={1} className="w-14 text-center" />
        <input type="color" value={color} onChange={(e) => setColor(e.target.value)}
               aria-label="Class color" className="h-7 w-9 cursor-pointer rounded border border-line bg-surface" />
        <Button size="xs" variant="primary" disabled={busy || !name.trim() || !bioLabel.trim() || !!keyHolder}
                data-testid="entity-class-add" onClick={() => void add()}>
          Add class
        </Button>
        {keyHolder && (
          <p role="alert" data-testid="entity-class-key-taken" className="w-full text-xs text-danger">
            The key {shortcut.trim()} already tags {keyHolder.name}.
          </p>
        )}
      </div>
      <div className="flex justify-end border-t border-line pt-3">
        <button type="button" className={modalBtn} onClick={onClose}>Close</button>
      </div>
    </Modal>
  )
}

export function EntitiesPage() {
  const { id } = useParams<{ id: string }>()
  return <EntitiesView key={id} jobId={id!} />
}

function EntitiesView({ jobId }: { jobId: string }) {
  const { canEdit: authCanEdit } = useAuth()
  const [name, setName] = useState('')
  const [myRole, setMyRole] = useState<EffectiveRole | undefined>(undefined)
  const canEdit = authCanEdit && (myRole === undefined || reaches(myRole, 'editor'))
  const [pages, setPages] = useState<TranscriptIndexPage[] | null>(null)
  const [pageIdx, setPageIdx] = useState(0)
  const [params, setParams] = useSearchParams()
  const pageInAddress = useRef(Number(params.get('page')))
  const [pageData, setPageData] = useState<TranscriptPageData | null>(null)
  const [classes, setClasses] = useState<EntityClass[]>([])
  const [entities, setEntities] = useState<EntitySpan[]>([])
  const [selection, setSelection] = useState<PendingSelection | null>(null)
  const [activeEntityId, setActiveEntityId] = useState<number | null>(null)
  // As in the transcript, a phone shows the text alone.
  const phone = useIsPhone()
  const touch = useIsCoarse()
  const [hoverPoly, setHoverPoly] = useState<number[][] | null>(null)
  const [split, setSplit] = useState(0.46)
  const [models, setModels] = useState<LlmModel[]>([])
  const [pretagModelId, setPretagModelId] = useState<string>('')
  const [pretagging, setPretagging] = useState(false)
  const [classesOpen, setClassesOpen] = useState(false)
  const [question, setQuestion] = useState<Question | null>(null)
  const [filterClassId, setFilterClassId] = useState<string>('')
  const [filterQuery, setFilterQuery] = useState('')
  const [undoStack, setUndoStack] = useState<EntityUndoOp[]>([])
  const [redoStack, setRedoStack] = useState<EntityUndoOp[]>([])
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  useAutoClear(error, setError)
  useAutoClear(notice, setNotice)

  const textContainerRef = useRef<HTMLDivElement>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  useCrumb(name ? `${name} · Entities` : 'Entities')

  useEffect(() => {
    getTranscript(jobId)
      .then((res) => {
        setName(res.job.name)
        setMyRole(res.job.my_role)
        setPages(res.pages)
        setPageIdx(Math.max(0, res.pages.findIndex((p) => p.id === pageInAddress.current)))
      })
      .catch((e: Error) => setError(e.message))
    listUsableLlmModels()
      .then((r) => {
        setModels(r.models)
        if (r.models.length > 0) setPretagModelId(String(r.models[0].id))
      })
      .catch(() => undefined)
  }, [jobId])

  const currentPage = pages && pages.length > 0 ? pages[Math.min(pageIdx, pages.length - 1)] : null

  // The address names the page on screen, so that a reload or a shared link opens it again.
  useEffect(() => {
    if (!currentPage || params.get('page') === String(currentPage.id)) return
    setParams((prev) => {
      const next = new URLSearchParams(prev)
      next.set('page', String(currentPage.id))
      return next
    }, { replace: true })
  }, [currentPage, params, setParams])

  // The page on screen: an answer for one left in the meantime is dropped.
  const currentPageId = useRef<number | undefined>(undefined)

  const refreshEntities = useCallback(() => {
    if (!currentPage) return
    listJobEntities(jobId, currentPage.id)
      .then((res) => {
        if (currentPageId.current !== currentPage.id) return
        setClasses(res.classes)
        setEntities(res.entities)
      })
      .catch((e: Error) => setError(e.message))
  }, [jobId, currentPage])

  const refreshPage = useCallback(() => {
    if (!currentPage) return
    getTranscriptPage(jobId, currentPage.idx)
      .then((data) => {
        if (currentPageId.current === currentPage.id) setPageData(data)
      })
      .catch((e: Error) => setError(e.message))
    refreshEntities()
  }, [jobId, currentPage, refreshEntities])

  useEffect(() => {
    if (!currentPage) return
    currentPageId.current = currentPage.id
    setSelection(null)
    setActiveEntityId(null)
    setUndoStack([])
    setRedoStack([])
    setPageData(null)
    setEntities([])
    refreshPage()
  }, [currentPage, refreshPage])

  const orderedLines = useMemo(() => {
    if (!pageData) return []
    return pageData.elements.flatMap((el) => el.lines)
  }, [pageData])

  const idxByLineId = useMemo(() => {
    const map = new Map<number, number>()
    orderedLines.forEach((ln, idx) => map.set(ln.id, idx))
    return map
  }, [orderedLines])

  const captureSelection = useCallback(() => {
    const root = textContainerRef.current
    const sel = document.getSelection()
    if (!root || !sel || sel.isCollapsed || sel.rangeCount === 0) {
      setSelection(null)
      return
    }
    const range = sel.getRangeAt(0)
    if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) {
      setSelection(null)
      return
    }
    const findLineEl = (node: Node): HTMLElement | null => {
      const el = node instanceof HTMLElement ? node : node.parentElement
      return el?.closest<HTMLElement>('[data-entity-line-id]') ?? null
    }
    const startEl = findLineEl(range.startContainer)
    const endEl = findLineEl(range.endContainer)
    if (!startEl || !endEl) {
      setSelection(null)
      return
    }
    const startLineId = Number(startEl.dataset.entityLineId)
    const endLineId = Number(endEl.dataset.entityLineId)
    const startOffset = charOffsetInLine(startEl, range.startContainer, range.startOffset)
    const endOffset = charOffsetInLine(endEl, range.endContainer, range.endOffset)
    if (startLineId === endLineId && startOffset >= endOffset) {
      setSelection(null)
      return
    }
    const first = idxByLineId.get(startLineId)
    const last = idxByLineId.get(endLineId)
    if (first === undefined || last === undefined) {
      setSelection(null)
      return
    }
    const text = orderedLines.slice(first, last + 1).map((line, i) => characters(lineText(line))
      .slice(i === 0 ? startOffset : 0, first + i === last ? endOffset : undefined).join('')).join('\n')
    if (!text.trim()) {
      setSelection(null)
      return
    }
    setSelection({ startLineId, startOffset, endLineId, endOffset, text })
  }, [orderedLines, idxByLineId])

  // Listen to selectionchange so touch and Apple Pencil text selection on iPadOS Safari
  // activates the class palette reliably without depending on mouseup.
  useEffect(() => {
    document.addEventListener('selectionchange', captureSelection)
    return () => document.removeEventListener('selectionchange', captureSelection)
  }, [captureSelection])

  const pushUndo = useCallback((op: EntityUndoOp) => {
    setUndoStack((prev) => [...prev.slice(-49), op])
    setRedoStack([])
  }, [])

  const applyClassToSelection = useCallback(async (cls: EntityClass) => {
    if (!currentPage || !selection || !canEdit) return
    try {
      const created = await createEntity(currentPage.id, {
        class_id: cls.id,
        start_line_id: selection.startLineId,
        start_offset: selection.startOffset,
        end_line_id: selection.endLineId,
        end_offset: selection.endOffset,
        text: selection.text,
      })
      pushUndo({ kind: 'create', entity: created })
      document.getSelection()?.removeAllRanges()
      setSelection(null)
      refreshEntities()
    } catch (e) {
      setError((e as Error).message)
      if (e instanceof ApiError && e.status === 409) refreshPage()
    }
  }, [currentPage, selection, canEdit, pushUndo, refreshEntities, refreshPage])

  const undoEntity = useCallback(async () => {
    if (!canEdit || !currentPage || undoStack.length === 0) return
    const op = undoStack[undoStack.length - 1]
    setUndoStack((prev) => prev.slice(0, -1))
    try {
      if (op.kind === 'create') {
        await deleteEntity(op.entity.id)
        setRedoStack((prev) => [...prev, op])
      } else if (op.kind === 'delete') {
        const recreated = await createEntity(currentPage.id, {
          class_id: op.entity.class_id,
          start_line_id: op.entity.start_line_id,
          start_offset: op.entity.start_offset,
          end_line_id: op.entity.end_line_id,
          end_offset: op.entity.end_offset,
        })
        if (!op.entity.checked || op.entity.needs_review) {
          await patchEntity(recreated.id, { checked: op.entity.checked, needs_review: op.entity.needs_review })
        }
        setRedoStack((prev) => [...prev, { kind: 'delete', entity: { ...op.entity, id: recreated.id } }])
      } else if (op.kind === 'matches') {
        const { count: n } = await dismissEntityMatches(op.entity.id)
        setNotice(`Took back ${count(n, 'suggestion')}.`)
        setRedoStack((prev) => [...prev, op])
      } else if (op.kind === 'patch') {
        await patchEntity(op.id, op.before)
        setRedoStack((prev) => [...prev, op])
      }
      refreshEntities()
    } catch (e) {
      setError((e as Error).message)
    }
  }, [canEdit, currentPage, undoStack, refreshEntities])

  const redoEntity = useCallback(async () => {
    if (!canEdit || !currentPage || redoStack.length === 0) return
    const op = redoStack[redoStack.length - 1]
    setRedoStack((prev) => prev.slice(0, -1))
    try {
      if (op.kind === 'create') {
        const recreated = await createEntity(currentPage.id, {
          class_id: op.entity.class_id,
          start_line_id: op.entity.start_line_id,
          start_offset: op.entity.start_offset,
          end_line_id: op.entity.end_line_id,
          end_offset: op.entity.end_offset,
        })
        if (!op.entity.checked || op.entity.needs_review) {
          await patchEntity(recreated.id, { checked: op.entity.checked, needs_review: op.entity.needs_review })
        }
        setUndoStack((prev) => [...prev, { kind: 'create', entity: { ...op.entity, id: recreated.id } }])
      } else if (op.kind === 'delete') {
        await deleteEntity(op.entity.id)
        setUndoStack((prev) => [...prev, op])
      } else if (op.kind === 'matches') {
        await suggestEntityMatches(op.entity.id)
        setUndoStack((prev) => [...prev, op])
      } else if (op.kind === 'patch') {
        await patchEntity(op.id, op.after)
        setUndoStack((prev) => [...prev, op])
      }
      refreshEntities()
    } catch (e) {
      setError((e as Error).message)
    }
  }, [canEdit, currentPage, redoStack, refreshEntities])

  // Keyboard shortcuts: Ctrl+Z / Ctrl+Shift+Z for undo/redo, and single-key class tagging
  // while text is selected.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')) {
        return
      }
      if (canEdit && (e.ctrlKey || e.metaKey) && !e.altKey) {
        if (e.key.toLowerCase() === 'z') {
          e.preventDefault()
          if (e.shiftKey) void redoEntity()
          else void undoEntity()
          return
        }
        if (e.key.toLowerCase() === 'y') {
          e.preventDefault()
          void redoEntity()
          return
        }
      }
      if (!selection || !canEdit || e.ctrlKey || e.metaKey || e.altKey) return
      const match = classes.find((c) => c.shortcut && c.shortcut.toLowerCase() === e.key.toLowerCase())
      if (match) {
        e.preventDefault()
        void applyClassToSelection(match)
      }
    }
    // Heard before the app's own commands: with text selected, a key a class has is meant for it.
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [selection, canEdit, classes, applyClassToSelection, undoEntity, redoEntity])

  const runPretag = async () => {
    if (!currentPage || !pretagModelId) return
    setPretagging(true)
    setError(null)
    try {
      const res = await pretagPageEntities(currentPage.id, Number(pretagModelId))
      setNotice(`Proposed ${res.entities.length} entit${res.entities.length === 1 ? 'y' : 'ies'} on this page.`)
      refreshEntities()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setPretagging(false)
    }
  }

  const confirmEntity = async (entity: EntitySpan) => {
    try {
      const before = { class_id: entity.class_id, checked: entity.checked, needs_review: entity.needs_review }
      const after = { class_id: entity.class_id, checked: true, needs_review: false }
      await patchEntity(entity.id, { checked: true, needs_review: false })
      pushUndo({ kind: 'patch', id: entity.id, before, after })
      refreshEntities()
    } catch (e) {
      setError((e as Error).message)
    }
  }

  const confirmAllOnPage = async () => {
    const pending = entities.filter((e) => e.placed && (!e.checked || e.needs_review))
    if (pending.length === 0) return
    try {
      for (const ent of pending) {
        await patchEntity(ent.id, { checked: true, needs_review: false })
      }
      setNotice(`Confirmed ${pending.length} entit${pending.length === 1 ? 'y' : 'ies'} on this page.`)
      refreshEntities()
    } catch (e) {
      setError((e as Error).message)
    }
  }

  const reclassifyEntity = async (entity: EntitySpan, classId: number) => {
    try {
      const before = { class_id: entity.class_id, checked: entity.checked, needs_review: entity.needs_review }
      const after = { class_id: classId, checked: true, needs_review: false }
      await patchEntity(entity.id, { class_id: classId, checked: true, needs_review: false })
      pushUndo({ kind: 'patch', id: entity.id, before, after })
      refreshEntities()
    } catch (e) {
      setError((e as Error).message)
    }
  }

  const removeEntity = async (entity: EntitySpan) => {
    try {
      await deleteEntity(entity.id)
      pushUndo({ kind: 'delete', entity })
      if (activeEntityId === entity.id) setActiveEntityId(null)
      refreshEntities()
    } catch (e) {
      setError((e as Error).message)
    }
  }

  const suggestMatches = async (entity: EntitySpan) => {
    try {
      const made = await suggestEntityMatches(entity.id)
      pushUndo({ kind: 'matches', entity })
      setNotice(`Suggested ${entity.class_name} for ${count(made.count, 'place')} on ${count(made.pages, 'page')}.`)
      refreshEntities()
    } catch (e) {
      setError((e as Error).message)
    }
  }

  const tagAll = async (entity: EntitySpan) => {
    const text = entity.text.replace(/\s+/g, ' ')
    try {
      const found = await countEntityMatches(entity.id)
      if (found.count === 0) {
        setNotice(`No other untagged "${text}" in this dataset.`)
        return
      }
      setQuestion({
        title: `Tag every "${text}"?`,
        text: `Suggests ${entity.class_name} for ${count(found.count, 'more place')} on ${
          count(found.pages, 'page')}. Each waits to be confirmed.`,
        action: `Suggest ${found.count}`,
        onConfirm: () => void suggestMatches(entity),
      })
    } catch (e) {
      setError((e as Error).message)
    }
  }

  const dismissMatches = async (entity: EntitySpan) => {
    try {
      const gone = await dismissEntityMatches(entity.id)
      setNotice(`Deleted ${count(gone.count, 'suggestion')} on ${count(gone.pages, 'page')}.`)
      refreshEntities()
    } catch (e) {
      setError((e as Error).message)
    }
  }

  const askToDismiss = (entity: EntitySpan) => setQuestion({
    title: `Delete every suggested "${entity.text_snapshot.replace(/\s+/g, ' ')}"?`,
    text: `Deletes the suggestions as ${entity.class_name} in the whole dataset that nobody has confirmed.`,
    action: 'Delete all',
    danger: true,
    onConfirm: () => void dismissMatches(entity),
  })

  const removeClass = async (cls: EntityClass) => {
    try {
      await deleteEntityClass(jobId, cls.id)
      refreshEntities()
    } catch (e) {
      setError((e as Error).message)
    }
  }

  const askToRemoveClass = (cls: EntityClass) => setQuestion({
    title: `Delete the class "${cls.name}"?`,
    text: 'Deletes the class and every tag of it in this dataset.',
    action: 'Delete',
    danger: true,
    onConfirm: () => void removeClass(cls),
  })

  const goToNextOpen = async () => {
    if (!currentPage || !pages) return
    try {
      const { page_id: next } = await nextOpenEntityPage(jobId, currentPage.id)
      if (next === null) setNotice('No tags left to confirm in this dataset.')
      else if (next === currentPage.id) setNotice('The only tags left to confirm are on this page.')
      else setPageIdx(Math.max(0, pages.findIndex((p) => p.id === next)))
    } catch (e) {
      setError((e as Error).message)
    }
  }

  const needsReviewCount = entities.filter((e) => e.needs_review).length
  const unconfirmedCount = entities.filter((e) => !e.checked).length
  const filteredEntities = useMemo(() => {
    const q = filterQuery.trim().toLowerCase()
    return entities.filter((ent) => {
      if (filterClassId && String(ent.class_id) !== filterClassId) return false
      if (q && !ent.text.toLowerCase().includes(q) && !ent.class_name.toLowerCase().includes(q)) return false
      return true
    })
  }, [entities, filterClassId, filterQuery])

  return (
    <div className="flex h-full flex-col bg-ground text-ink" data-testid="entities-page">
      <div className="flex flex-wrap items-center gap-3 border-b border-line bg-surface px-4 py-1.5 phone:gap-y-1 phone:px-3 phone:py-1">
        <DatasetViews jobId={jobId} active="entities" />
        <div className="ml-auto flex flex-wrap items-center gap-2 phone:w-full phone:flex-nowrap phone:overflow-x-auto phone:no-scrollbar">
          {pages && pages.length > 0 && (
            <div className="flex shrink-0 items-center gap-1.5 whitespace-nowrap text-xs">
              <Button size="xs" disabled={pageIdx <= 0} onClick={() => setPageIdx((i) => Math.max(0, i - 1))}
                      data-testid="entities-prev-page" aria-label="Previous page" title="Previous page" className={ICON_BUTTON}>
                <ChevronIcon dir="left" />
              </Button>
              <PageNumber at={pageIdx} total={pages.length} onGo={setPageIdx} />
              <Button size="xs" disabled={pageIdx >= pages.length - 1}
                      onClick={() => setPageIdx((i) => Math.min(pages.length - 1, i + 1))}
                      data-testid="entities-next-page" aria-label="Next page" title="Next page" className={ICON_BUTTON}>
                <ChevronIcon dir="right" />
              </Button>
              {canEdit && (
                <Button size="xs" onClick={() => void goToNextOpen()} data-testid="entities-next-open"
                        title="Go to the next page with tags to confirm or review">
                  Next unconfirmed
                </Button>
              )}
            </div>
          )}
          {canEdit && models.length > 0 && currentPage && (
            <div className="flex items-center gap-1">
              <select
                value={pretagModelId}
                onChange={(e) => setPretagModelId(e.target.value)}
                aria-label="LLM model for entity pre-tagging"
                data-testid="entities-pretag-model"
                className="rounded border border-line-strong bg-surface px-2 py-1 text-xs text-ink"
              >
                {models.map((m) => <option key={m.id} value={String(m.id)}>{m.label}</option>)}
              </select>
              <Button size="xs" disabled={pretagging} onClick={() => void runPretag()}
                      data-testid="entities-pretag-btn">
                {pretagging ? 'Pre-tagging…' : 'LLM pre-tag'}
              </Button>
            </div>
          )}
          {canEdit && (
            <div className="flex items-center gap-1">
              <Button size="xs" disabled={undoStack.length === 0} onClick={() => void undoEntity()}
                      data-testid="entities-undo" aria-label="Undo" title="Undo (Ctrl+Z)" className={ICON_BUTTON}>
                <UndoIcon />
              </Button>
              <Button size="xs" disabled={redoStack.length === 0} onClick={() => void redoEntity()}
                      data-testid="entities-redo" aria-label="Redo" title="Redo (Ctrl+Shift+Z)" className={ICON_BUTTON}>
                <UndoIcon redo />
              </Button>
            </div>
          )}
          {canEdit && (
            <Button size="xs" onClick={() => setClassesOpen(true)} data-testid="entities-manage-classes">
              Classes
            </Button>
          )}
          {canEdit && <div className="flex items-center gap-1 phone:hidden" data-testid="entities-exports">
            <a href={entityExportUrl(jobId, 'tei')} download
               className="rounded border border-line-strong bg-surface px-2 py-1 text-xs text-ink hover:border-accent">
              TEI
            </a>
            <a href={entityExportUrl(jobId, 'json')} download
               className="rounded border border-line-strong bg-surface px-2 py-1 text-xs text-ink hover:border-accent">
              JSON
            </a>
            <a href={entityExportUrl(jobId, 'bio')} download
               className="rounded border border-line-strong bg-surface px-2 py-1 text-xs text-ink hover:border-accent">
              BIO
            </a>
          </div>}
        </div>
      </div>

      {(error || notice) && (
        <div className="border-b border-line bg-surface px-4 py-1.5 text-xs">
          {error && <span className="text-danger" data-testid="entities-error">{error}</span>}
          {notice && <span className="text-ok" data-testid="entities-notice">{notice}</span>}
        </div>
      )}

      {pages && pages.length === 0 ? (
        <div className="flex flex-1 items-center justify-center text-sm text-ink-muted">
          No pages in this dataset yet.
        </div>
      ) : (
        <div ref={bodyRef} className="flex min-h-0 flex-1">
          <div style={{ width: `${split * 100}%` }}
               className={`relative min-w-0 items-center justify-center overflow-hidden bg-raised p-4 ${phone ? 'hidden' : 'flex'}`}>
            {pageData && (
              <div className="relative flex h-full w-full items-center justify-center">
                <img
                  src={renditionUrl(pageData.id, 'screen', pageData.rotation)}
                  alt={pageData.filename}
                  className="max-h-full max-w-full rounded object-contain shadow-sm"
                />
                {hoverPoly && pageData.width && pageData.height && (
                  <LineInk size={[pageData.width, pageData.height]} polygon={hoverPoly} />
                )}
              </div>
            )}
          </div>

          <Splitter
            orientation="vertical"
            className={phone ? 'hidden' : ''}
            onPointerDown={(e) => {
              e.preventDefault()
              const move = (ev: PointerEvent) => {
                const rect = bodyRef.current?.getBoundingClientRect()
                if (!rect || rect.width <= 0) return
                setSplit(Math.min(0.7, Math.max(0.28, (ev.clientX - rect.left) / rect.width)))
              }
              const up = () => {
                window.removeEventListener('pointermove', move)
                window.removeEventListener('pointerup', up)
                window.removeEventListener('pointercancel', up)
              }
              window.addEventListener('pointermove', move)
              window.addEventListener('pointerup', up)
              window.addEventListener('pointercancel', up)
            }}
          />

          <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-surface">
            {/* Entity class palette */}
            <div className="border-b border-line px-4 py-2 phone:px-3 phone:py-1" data-testid="entity-palette">
              <div className="flex flex-wrap items-center gap-1.5 phone:flex-nowrap phone:overflow-x-auto phone:no-scrollbar">
                {classes.map((cls) => (
                  <button
                    key={cls.id}
                    type="button"
                    disabled={!canEdit || !selection}
                    data-testid="entity-class-btn"
                    data-class={cls.name}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => void applyClassToSelection(cls)}
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium text-ink transition disabled:cursor-default disabled:opacity-75"
                    style={{
                      borderColor: cls.color,
                      backgroundColor: `${cls.color}22`,
                    }}
                    title={`Tag selection as ${cls.name} (<${cls.tei_tag}> / ${cls.bio_label})${cls.shortcut ? ` [key ${cls.shortcut}]` : ''}`}
                  >
                    {cls.shortcut && (
                      <kbd className="rounded bg-surface/80 px-1 font-mono text-[10px] phone:hidden">{cls.shortcut}</kbd>
                    )}
                    <span>{cls.name}</span>
                  </button>
                ))}
              </div>
              <p className="mt-1.5 text-xs text-ink-muted" data-testid="entity-selection-hint">
                {selection
                  ? `Selected "${selection.text.trim().slice(0, 60)}${selection.text.trim().length > 60 ? '…' : ''}" - ${touch ? 'tap a class above' : 'click a class above or press its key'}.`
                  : touch ? 'Select text below, then tap a class.'
                  : 'Select text across one or more lines below, then click a class or press its shortcut key.'}
              </p>
            </div>

            {/* Running text with inline entity highlights */}
            <div
              ref={textContainerRef}
              onMouseUp={captureSelection}
              onKeyUp={captureSelection}
              data-testid="entities-text"
              className="min-h-0 flex-1 overflow-y-auto px-5 py-4 phone:px-2 phone:py-2 font-serif text-[15px] leading-relaxed"
            >
              {orderedLines.length === 0 ? (
                <p className="font-sans text-sm text-ink-muted">
                  {pageData ? 'No transcribed lines on this page yet.' : 'Loading…'}
                </p>
              ) : (
                <div className="space-y-1.5">
                  {orderedLines.map((line, lineIdx) => {
                    const segs = entitySegments(lineText(line), lineIdx, idxByLineId, entities)
                    return (
                      <div
                        key={line.id}
                        data-entity-line-id={line.id}
                        data-testid="entity-line"
                        onMouseEnter={() => setHoverPoly(line.polygon ?? null)}
                        onMouseLeave={() => setHoverPoly(null)}
                        className="rounded px-1.5 py-0.5 hover:bg-ground/60"
                      >
                        {segs.length === 0 ? (
                          <span className="text-ink-subtle">&nbsp;</span>
                        ) : (
                          segs.map((seg, i) => seg.entities.reduceRight<ReactNode>((content, ent) => (
                            <mark
                              key={i}
                              data-testid="entity-highlight"
                              data-entity-id={ent.id}
                              data-class={ent.class_name}
                              onClick={(e) => { e.stopPropagation(); setActiveEntityId(ent.id) }}
                              className={`cursor-pointer rounded-sm px-0.5 text-ink ${
                                activeEntityId === ent.id ? 'ring-2 ring-accent' : ''
                              } ${ent.needs_review ? 'ring-1 ring-warn' : ''}`}
                              style={{
                                backgroundColor: `${ent.color}28`,
                                borderBottom: `2px ${ent.checked ? 'solid' : 'dashed'} ${ent.color}`,
                              }}
                              title={`${ent.class_name} (${ent.bio_label})${ent.needs_review ? ' - needs review after text edit' : ''}${!ent.checked ? ' - unconfirmed' : ''}`}
                            >
                              {content}
                              {seg.labelled.includes(ent) && (
                                <span
                                  data-entity-badge=""
                                  className="ml-1 inline-block select-none rounded px-1 align-baseline font-sans text-[10px] font-medium"
                                  style={{ backgroundColor: ent.color, color: '#fff' }}
                                >
                                  {ent.bio_label}{ent.needs_review ? ' !' : ''}
                                </span>
                              )}
                            </mark>
                          ), <span key={i}>{seg.text}</span>))
                        )}
                      </div>
                    )
                  })}
                </div>
              )}
            </div>

            {/* Entities on this page */}
            <div className="max-h-56 overflow-y-auto border-t border-line bg-ground/40 px-4 py-2.5"
                 data-testid="entity-list">
              <div className="mb-1.5 flex flex-wrap items-center gap-2 text-xs">
                <span className="font-medium text-ink">
                  Entities on this page ({filteredEntities.length === entities.length
                    ? entities.length
                    : `${filteredEntities.length} / ${entities.length}`})
                </span>
                {needsReviewCount > 0 && (
                  <Badge tone="warn">{needsReviewCount} needs review</Badge>
                )}
                {unconfirmedCount > 0 && (
                  <Badge tone="accent">{unconfirmedCount} unconfirmed</Badge>
                )}
                <div className="ml-auto flex flex-wrap items-center gap-1.5">
                  {entities.length > 0 && (
                    <>
                      <select
                        value={filterClassId}
                        onChange={(e) => setFilterClassId(e.target.value)}
                        aria-label="Filter entities by class"
                        data-testid="entities-filter-class"
                        className="rounded border border-line bg-surface px-1.5 py-0.5 text-[11px] text-ink"
                      >
                        <option value="">All classes</option>
                        {classes.map((c) => <option key={c.id} value={String(c.id)}>{c.name}</option>)}
                      </select>
                      <input
                        type="search"
                        value={filterQuery}
                        onChange={(e) => setFilterQuery(e.target.value)}
                        placeholder="Filter text…"
                        aria-label="Filter entities by text"
                        data-testid="entities-filter-query"
                        className="w-28 rounded border border-line bg-surface px-1.5 py-0.5 text-[11px] text-ink"
                      />
                    </>
                  )}
                  {canEdit && entities.some((e) => e.placed && (!e.checked || e.needs_review)) && (
                    <Button size="xs" variant="primary" data-testid="entities-confirm-all"
                            onClick={() => void confirmAllOnPage()}>
                      Confirm all
                    </Button>
                  )}
                </div>
              </div>
              {filteredEntities.length === 0 ? (
                <p className="text-xs text-ink-subtle">
                  {entities.length === 0 ? 'No entities tagged on this page yet.' : 'No entities match the current filter.'}
                </p>
              ) : (
                <ul className="space-y-1">
                  {filteredEntities.map((ent) => (
                    <li
                      key={ent.id}
                      data-testid="entity-row"
                      data-entity-id={ent.id}
                      onClick={() => setActiveEntityId(ent.id)}
                      className={`flex flex-wrap items-center gap-2 rounded border px-2 py-1 text-xs ${
                        activeEntityId === ent.id ? 'border-accent bg-accent-wash/40' : 'border-line bg-surface'
                      }`}
                    >
                      <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: ent.color }} />
                      <span className="max-w-56 truncate font-medium text-ink" title={ent.text}>
                        {ent.text.replace(/\n/g, ' ↵ ')}
                      </span>
                      {canEdit && ent.placed ? (
                        <select
                          value={ent.class_id}
                          onChange={(e) => void reclassifyEntity(ent, Number(e.target.value))}
                          aria-label={`Class for ${ent.text}`}
                          className="rounded border border-line bg-ground px-1.5 py-0.5 text-[11px] text-ink"
                        >
                          {classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                        </select>
                      ) : (
                        <Badge>{ent.class_name}</Badge>
                      )}
                      {ent.source === 'match' && !ent.checked && <Badge tone="accent">Suggested</Badge>}
                      {ent.source === 'llm' && <Badge tone="accent">LLM</Badge>}
                      {ent.needs_review && (
                        <Badge tone="warn">{ent.placed ? 'needs review' : 'text is gone'}</Badge>
                      )}
                      {ent.needs_review && ent.placed && ent.text !== ent.text_snapshot && (
                        <span className="max-w-56 truncate text-ink-muted" data-testid="entity-was">
                          was {ent.text_snapshot.replace(/\n/g, ' ↵ ')}
                        </span>
                      )}
                      <div className="ml-auto flex items-center gap-1.5">
                        {canEdit && ent.placed && (!ent.checked || ent.needs_review) && (
                          <Button size="xs" variant="primary" data-testid="entity-confirm"
                                  onClick={(e) => { e.stopPropagation(); void confirmEntity(ent) }}>
                            Confirm
                          </Button>
                        )}
                        {canEdit && ent.placed && ent.checked && !ent.needs_review && (
                          <Button size="xs" data-testid="entity-tag-all"
                                  title="Suggest this class wherever the dataset has the same text"
                                  onClick={(e) => { e.stopPropagation(); void tagAll(ent) }}>
                            Tag all
                          </Button>
                        )}
                        {canEdit && ent.source === 'match' && !ent.checked && (
                          <button
                            type="button"
                            data-testid="entity-dismiss-all"
                            title="Delete every unconfirmed suggestion like this one in the dataset"
                            onClick={(e) => { e.stopPropagation(); askToDismiss(ent) }}
                            className="text-ink-subtle hover:text-danger"
                          >
                            Delete all like this
                          </button>
                        )}
                        {canEdit && (
                          <button
                            type="button"
                            data-testid="entity-delete"
                            onClick={(e) => { e.stopPropagation(); void removeEntity(ent) }}
                            className="text-ink-subtle hover:text-danger"
                          >
                            Delete
                          </button>
                        )}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </div>
      )}

      {question && <ConfirmDialog question={question} onClose={() => setQuestion(null)} />}

      {classesOpen && !question && (
        <ClassesModal
          jobId={jobId}
          classes={classes}
          onChanged={refreshEntities}
          onRemove={askToRemoveClass}
          onClose={() => setClassesOpen(false)}
          onError={setError}
        />
      )}
    </div>
  )
}
