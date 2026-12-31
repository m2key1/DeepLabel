import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import {
  cancelJob,
  resumeJob,
  startJob,
  redetectPreview,
  reocr,
  reocrPreview,
  downloadMaskSet,
  getJob,
  isUncounted,
  getLlmReadStatus,
  cancelLlmRead,
  getJobMapClasses,
  getPage,
  getNewerModels, getReviewQueue, retryLlmReads,
  isTileTask,
  jobEventsUrl,
  purgePreview,
  renditionUrl,
  setJobChecked,
  setLineWidth,
  setJobNote,
  setNewPagesTest,
  setPageNote,
  markTestPages,
  listPageTypes,
  setPagesType,
  assignPages,
  BLANK_PAGE_TYPE,
  TEXT_PAGE_TYPE,
  setPageLayoutChecked,
  setPagesDeleted,
  runPagesPhase,
  uploadPages,
  listPageRows,
  retryIiifDownloads,
  stepsNotRun,
  ApiError,
} from '../api'
import type {
  JobEvent, NewerModelOffer, JobWithoutPages, LlmReadStatus, MapClass, PageDetail,
  PageFilter as PageFilterKey, PagePhase, PageRows, PageSort, PageSummary, PageType, PurgeManifest, Region, ReviewState,
  ReviewQueue, StaleLines, StepsNotRun, UnreadablePage, IiifSource,
} from '../api'
import { useAuth } from '../auth'
import { useCommand } from '../commands'
import { usePresence, usePresenceLocation } from '../presence'
import { useSetCrumbs } from '../components/NavBar'
import { PresenceAvatars } from '../components/presence/PresenceAvatars'
import { Modal, modalBtn, modalPrimaryBtn } from '../components/Modal'
import { NoteTag } from '../components/NoteTag'
import { CaretIcon, CheckIcon, DownloadIcon, FlaskIcon, KebabIcon, PlayIcon } from '../components/icons'
import { TEST_PAGE_MEANING, TestDataChip, TestPageSwitch } from '../components/TestPage'
import { Badge, ChipButton } from '../components/ui/Badge'
import type { Tone } from '../components/ui/Badge'
import { DatasetViews } from '../components/job/DatasetViews'
import { PhaseStrip } from '../components/job/PhaseStrip'
import { Avatar } from '../components/ui/Avatar'
import { loadHiddenColumns, pageStatus, saveHiddenColumns } from '../components/job/pageColumns'
import { FailedPageStatus } from '../components/job/RunError'
import { appendRows, fetchWindow } from '../components/job/pageWindow'

/** A screenful. Large enough that a volume is scrolled rather than paged through,
 *  small enough that 18,580 pages never arrive at once. */
const PAGE_SIZE = 200
const INGEST_REFRESH_MS = 5_000
const ROWS_RETRY_MS = 1_000
const ROWS_RETRY_MAX_MS = 30_000

/** A read lost on the way or failed by a server that may be back in a moment; a refusal
 *  answers the same however often it is asked. */
const worthRetrying = (error: unknown) => !(error instanceof ApiError) || error.status >= 500
// Far above the slowest real answer (well under a second on the largest dataset), so only a
// read that will never answer is given up on.
const ROWS_TIMEOUT_MS = 30_000

function withinTime<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error('the page table did not answer in time')), ms)
    promise.then(
      (value) => { window.clearTimeout(timer); resolve(value) },
      (error) => { window.clearTimeout(timer); reject(error) })
  })
}
import { BarDivider, Button, buttonClass } from '../components/ui/Button'
import { ActionMenu } from '../components/job/ActionMenu'
import { SwitchKnob } from '../components/ui/SwitchKnob'
import { AddPagesDialog } from '../components/job/AddPagesDialog'
import { UploadProgress, type UploadState } from '../components/ui/UploadProgress'
import { MaskExportDialog } from '../components/job/MaskExportDialog'
import { PurgeDialog } from '../components/job/PurgeDialog'
import { RedetectDialog } from '../components/job/RedetectDialog'
import { LlmReadDialog } from '../components/job/LlmReadDialog'
import { DocumentsDialog } from '../components/corpus/DocumentsDialog'
import { cutReference, listDocuments, type CorpusDocument } from '../lib/corpusApi'
import { NewerModelsDialog } from '../components/job/NewerModelsDialog'
import { LlmProgress } from '../components/job/LlmProgress'
import { ExportBlockedNote, ExportMenu, exportBlocked } from '../components/job/ExportMenu'
import { DataUseChips } from '../components/job/DataUseSwitches'
import { LayoutClassesDialog } from '../components/job/LayoutClassesDialog'
import { PageTypesDialog } from '../components/job/PageTypesDialog'
import { AssignPagesDialog } from '../components/job/AssignPagesDialog'
import { formatRanges } from '../components/job/PagePicker'
import { useAssignments } from '../components/job/assignments'
import { PageRightsDialog, RightsChip } from '../components/job/RightsDialog'
import { RemoveReadingsDialog } from '../components/job/RemoveReadingsDialog'
import { SettleAgainDialog } from '../components/job/SettleAgainDialog'
import { RepredictDialog } from '../components/job/RepredictDialog'
import { MISSED_STEPS, RerunDialog, STEP_NAME } from '../components/job/RerunDialog'
import { CheckDialog } from '../components/job/CheckDialog'
import { CopyImageButton } from '../components/CopyImageButton'
import {
  REVIEW_THRESHOLDS, classColor, confBadgeClass, confOutlineClass, getReviewConf, isBusy,
  plural, setReviewConf,
} from '../util'
import { widePageShell } from '../components/ui/page'
import { menuTrigger, useDismiss } from '../components/ui/menu'
import { useAutoClear } from '../messages'
import { Check, Select } from '../components/ui/Field'
import { usePolling } from '../hooks/usePolling'
import { percent } from '../lib/errorRate'
import { reaches } from '../lib/roles'
import { cardChrome, popoverChrome } from '../components/ui/Card'


const PHASE_LABELS: Record<PagePhase, string> = {
  layout: 'Layout detection',
  lines: 'Line detection',
  ocr: 'A re-read',
}

type SortKey = 'idx' | 'filename' | 'assignee' | 'review' | 'dimensions' | 'status' | 'type' | 'layout' | 'lines' | 'checked' | 'cer' | 'confidence'
  | 'llm' | 'regions' | 'test'

// Why a page is left out of the work, on hover over its status.
const LEFT_OUT: Record<string, string> = {
  duplicate: 'The same scan as another page here - not counted, nothing to review',
  unreadable: 'Ingest could not read this scan - not counted, nothing to review',
}

/** What a run changes on a dataset, as one string two looks at it can be compared by. */
const runState = (job: Pick<JobWithoutPages, 'status' | 'counters'>) =>
  JSON.stringify([job.status, job.counters])

type Column = { key: SortKey; label: string; title?: string }

type PageFilter = PageFilterKey

const PAGE_SEARCH = 'page-search'

const withParam = (params: URLSearchParams, key: string, value: string) => {
  const next = new URLSearchParams(params)
  if (value) next.set(key, value)
  else next.delete(key)
  return next
}

type PageFilterDef = { key: PageFilter; label: string; editorsOnly?: boolean; person?: string }

// Chips that are noise on the datasets that have none of their pages, so they show only once
// there are some - or while one is the selected filter, which has to stay put.
// The bulk bar's choice for taking pages back; no username is written this way.
const NOBODY_OPTION = '(nobody)'

const HIDDEN_WHEN_EMPTY = new Set<string>(['deleted', 'no-layout', 'test-pages', 'found-nothing', 'mine',
  'partly-handed-in', 'handed-in', 'sent-back', 'signed-off'])

// Where a page stands in review (#36), as its chip in the table says it; a double-keyed page
// is partly handed in while one of its two keyers is (#37).
const REVIEW_SHOWN: Record<Exclude<ReviewState, null>, { label: string; tone: Tone }> = {
  partly_handed_in: { label: '1 of 2 handed in', tone: 'neutral' },
  handed_in: { label: 'Handed in', tone: 'accent' },
  sent_back: { label: 'Sent back', tone: 'warn' },
  signed_off: { label: 'Signed off', tone: 'ok' },
}

// What each chip matches, and how many, is the backend's (page_rows.FILTERS): one rule in
// one place, so a chip's count and its rows cannot disagree. This only says which chips a
// dataset of this shape offers.
//
// A delete has to read as permanent, so a deleted page shows up in no filter but its
// own - which only someone who may edit the dataset sees, to restore it from.
//
// A tile has no layout and no lines: its one review is the Reviewed flag, so a map job gets
// that chip and none of the text ones, which could only ever come back empty. A dataset
// that skipped layout has no layout to mark complete, so the layout chips go there.
const pageFilters = (isMap: boolean, noLayout: boolean, withDocuments: boolean, types: PageType[],
                     assignees: string[]): PageFilterDef[] => [
  { key: 'all', label: 'All' },
  // Whose work a page is (#137): the pages handed to oneself, to nobody, or to one person.
  ...(isMap ? [] : [
    { key: 'mine' as PageFilter, label: 'Assigned to me' },
    { key: 'unassigned' as PageFilter, label: 'Unassigned' },
    ...assignees.map((name) => ({ key: `assigned:${name}` as PageFilter, label: name, person: name })),
    // Where pages stand in review (#36): handed in, sent back, signed off.
    ...Object.entries(REVIEW_SHOWN).map(([state, { label }]) =>
      ({ key: state.replaceAll('_', '-') as PageFilter, label })),
  ]),
  ...(isMap ? [
    { key: 'reviewed' as PageFilter, label: 'Reviewed' },
  ] : [
    { key: 'lines-reviewed' as PageFilter, label: 'Text checked' },
    ...(noLayout ? [] : [{ key: 'layout-reviewed' as PageFilter, label: 'Layout reviewed' }]),
    { key: 'unreviewed-lines' as PageFilter, label: 'Text unchecked' },
    { key: 'lines-complete' as PageFilter, label: 'Lines complete' },
    { key: 'lines-unchecked' as PageFilter, label: 'Lines unchecked' },
  ]),
  ...(noLayout ? [] : [{ key: 'layout-unchecked' as PageFilter, label: isMap ? 'Not reviewed' : 'Layout unchecked' }]),
  // Detection found no box here, so on a per-crop dataset its lines are whatever the
  // fallback scraped off the whole page - which is exactly the set worth re-running. Only
  // offered where layout runs: without it every page has no boxes and the chip means
  // nothing.
  ...(isMap || noLayout ? [] : [{ key: 'no-layout' as PageFilter, label: 'No layout' }]),
  ...(isMap ? [] : [{ key: 'test-pages' as PageFilter, label: 'Test pages' }]),
  ...(isMap ? [] : [{ key: 'has-note' as PageFilter, label: 'Has note' }]),
  // A type's pages, but not Text's: every page nobody gave a type is text, which is nearly all.
  ...types.filter((type) => type.id !== TEXT_PAGE_TYPE).map((type) => ({ key: `type:${type.id}` as PageFilter, label: type.name })),
  // Line detection went over these and found nothing; offered as blank, one by one or as a selection.
  ...(isMap ? [] : [{ key: 'found-nothing' as PageFilter, label: 'Found nothing' }]),
  // Pages no line of which anchored a stretch of the documents cut onto the dataset.
  ...(withDocuments ? [{ key: 'no-document-match' as PageFilter, label: 'No document match' }] : []),
  { key: 'deleted', label: 'Deleted', editorsOnly: true },
]

const TEXT_COLUMNS: Column[] = [
  { key: 'idx', label: '#' },
  { key: 'filename', label: 'Filename' },
  { key: 'assignee', label: 'Assigned to', title: 'Whom a Manager handed the page to' },
  { key: 'review', label: 'Review', title: 'Handed in by its assignee, then signed off or sent back by an Editor' },
  { key: 'dimensions', label: 'Dimensions' },
  { key: 'status', label: 'Status' },
  { key: 'type', label: 'Type', title: 'Cover, blank and the rest: which steps a run takes on the page' },
  { key: 'layout', label: 'Layout', title: 'Marked layout complete - auto-exported as a COCO layout dataset' },
  { key: 'lines', label: 'Lines', title: 'Marked lines complete - used to train line detection' },
  { key: 'checked', label: 'OCR checked', title: 'Lines whose text has been reviewed' },
  { key: 'cer', label: 'CER', title: 'Characters the OCR got wrong, against the checked lines; WER on hover' },
  { key: 'confidence', label: 'Confidence', title: 'Worst / average line confidence' },
  { key: 'llm', label: 'LLM', title: 'Language models holding a reading of this page' },
  { key: 'test', label: 'Test', title: TEST_PAGE_MEANING },
]

// A page's size says least about its work, so it is the column a window narrower than a
// laptop's goes without, to keep the rest of the row in its card. With the CER beside the
// preview, a laptop's goes without it too.
const narrowHidden = (key: SortKey, withCer: boolean) =>
  (key !== 'dimensions' ? '' : withCer ? 'max-2xl:hidden' : 'max-lg:hidden')

// Without a layout there is nothing to mark complete, and the review unit is the line.
const NO_LAYOUT_COLUMNS: Column[] = TEXT_COLUMNS
  .filter((c) => c.key !== 'layout')
  .map((c) => (c.key === 'checked'
    ? { ...c, label: 'Text checked', title: 'Lines whose text has been reviewed' }
    : c))

const MAP_COLUMNS: Column[] = [
  { key: 'idx', label: '#' },
  { key: 'filename', label: 'Filename' },
  { key: 'dimensions', label: 'Dimensions' },
  { key: 'status', label: 'Status' },
  { key: 'layout', label: 'Reviewed', title: 'Marked reviewed - eligible for mask export' },
  { key: 'regions', label: 'Regions', title: 'Annotations on this tile' },
]

// Map tiles are reviewed whole (the Reviewed column), so this column counts shapes rather
// than rating them. A line job only renames it.
const LINE_COLUMNS: Column[] = MAP_COLUMNS.map((c) =>
  c.key === 'regions' ? { key: 'regions', label: 'Lines', title: 'Traced lines on this tile' } : c,
)

// The columns a phone keeps in view while the rest of the table scrolls under them: fixed
// widths, so each knows where the one before it ends.
const PINNED = 'max-md:sticky max-md:z-10 max-md:bg-surface'
const PIN = {
  check: `${PINNED} max-md:left-0 max-md:w-11 max-md:min-w-11 phone:text-center`,
  image: `${PINNED} max-md:left-11 max-md:w-16 max-md:min-w-16`,
  number: `${PINNED} max-md:left-27`,
}

import { visibleSelectionState } from './jobSelection'

function thumbWidth(page: PageSummary): number {
  return page.width && page.height ? Math.max(16, Math.round((56 * page.width) / page.height)) : 42
}

export function JobDetailPage() {
  const { id } = useParams<{ id: string }>()
  return <JobDetailView key={id} jobId={id!} />
}

function JobDetailView({ jobId }: { jobId: string }) {
  const { user, isAdmin } = useAuth()
  const navigate = useNavigate()
  const [job, setJob] = useState<JobWithoutPages | null>(null)
  const [error, setError] = useState<string | null>(null)
  useAutoClear(error, setError)
  const [notice, setNotice] = useState<string | null>(null)
  useAutoClear(notice, setNotice)
  const [sseRetry, setSseRetry] = useState(0)
  const [rerunOpen, setRerunOpen] = useState(false)
  const [rerunOnMissing, setRerunOnMissing] = useState(false)
  const [notRun, setNotRun] = useState<StepsNotRun | null>(null)
  const [stale, setStale] = useState<StaleLines | null>(null)
  const [redetectOpen, setRedetectOpen] = useState(false)
  const [reocrCount, setReocrCount] = useState(0)
  const [addOpen, setAddOpen] = useState(false)
  const [dragging, setDragging] = useState(false)
  const dragDepth = useRef(0)
  const [upload, setUpload] = useState<UploadState | null>(null)
  const fileInput = useRef<HTMLInputElement | null>(null)
  // Unset follows the dataset's "New pages are test pages".
  const [addAsTest, setAddAsTest] = useState<boolean | null>(null)
  const [selected, setSelected] = useState<Set<number>>(new Set())
  const [anchor, setAnchor] = useState<number | null>(null)
  const [purgeOpen, setPurgeOpen] = useState(false)
  const [purgeable, setPurgeable] = useState<PurgeManifest | null>(null)
  const [maskOpen, setMaskOpen] = useState(false)
  const [downloadingMasks, setDownloadingMasks] = useState(false)
  const [downloadingFullMaps, setDownloadingFullMaps] = useState(false)
  const [repredictOpen, setRepredictOpen] = useState(false)
  const [llmOpen, setLlmOpen] = useState(false)
  const [documents, setDocuments] = useState<CorpusDocument[]>([])
  const [documentsOpen, setDocumentsOpen] = useState(false)
  const [checkOpen, setCheckOpen] = useState(false)
  const [newerModels, setNewerModels] = useState<NewerModelOffer[]>([])
  const [settleOpen, setSettleOpen] = useState(false)
  const [removeReadingsOpen, setRemoveReadingsOpen] = useState(false)
  const [classesOpen, setClassesOpen] = useState(false)
  const [pageTypesOpen, setPageTypesOpen] = useState(false)
  // The pages the dialog opens on, as ranges; null while it is closed.
  const [assigning, setAssigning] = useState<string | null>(null)
  const [rightsOf, setRightsOf] = useState<number[] | null>(null)
  const [pageTypes, setPageTypes] = useState<PageType[]>([])
  // The pages a read is scoped to, or undefined for the whole dataset. Held apart from the
  // table's selection, which the dialog must not follow while it is open.
  const [llmPages, setLlmPages] = useState<number[] | undefined>(undefined)
  const [llmStatus, setLlmStatus] = useState<LlmReadStatus | null>(null)
  // A failed reading is counted for as long as it is stored, so the banner stayed up for
  // good once anything had failed. Dismissing hides it until the next run starts.
  const [llmDismissed, setLlmDismissed] = useState(false)

  const [review, setReview] = useState<ReviewQueue | null>(null)
  const [maxConf, setMaxConf] = useState(getReviewConf)
  const [exportOpen, setExportOpen] = useState(false)

  useDismiss(exportOpen, () => setExportOpen(false))

  const setCrumbs = useSetCrumbs()
  const jobName = job?.name
  useEffect(() => {
    setCrumbs(jobName ? [{ label: jobName }] : [])
    return () => setCrumbs([])
  }, [setCrumbs, jobName])

  const { onPage } = usePresence()
  usePresenceLocation({ job_id: jobId })

  // Hover a page row to peek at its marked-up layout on the side; click still opens it.
  // The table's rows come a screenful at a time. Every row ever loaded is also kept by
  // id, because a selection made under one filter has to keep meaning something under
  // the next - which of them are deleted decides whether the bulk bar offers Restore.
  const [rows, setRows] = useState<PageSummary[]>([])
  const [matched, setMatched] = useState(0)
  const [chipCounts, setChipCounts] = useState<Record<string, number>>({})
  // How deep the table has been walked, which a reload after an edit fetches again.
  const shown = useRef(PAGE_SIZE)
  // Only the newest request may write the rows: an older answer arriving after it
  // would put back a filter, an ordering or an edit that has since moved on.
  const rowsRequest = useRef(0)
  const rowsRetry = useRef<number | undefined>(undefined)
  const [rowsLoading, setRowsLoading] = useState(false)
  const seenRows = useRef<Map<number, PageSummary>>(new Map())
  const [hiddenColumns, setHiddenColumns] = useState<string[]>(loadHiddenColumns)
  const [columnsOpen, setColumnsOpen] = useState(false)

  useDismiss(columnsOpen, () => setColumnsOpen(false))

  const [hoverId, setHoverId] = useState<number | null>(null)
  const [preview, setPreview] = useState<PageDetail | null>(null)
  const previewCache = useRef<Map<number, PageDetail>>(new Map())
  const hoverRef = useRef<number | null>(null)
  const hoverTimer = useRef<number | null>(null)
  useEffect(() => () => {
    if (hoverTimer.current) clearTimeout(hoverTimer.current)
  }, [])

  /** A page has something to show once it has been ingested. Deleted, duplicate and
   *  unreadable pages never got a rendition, and a pending one has not been written yet. */
  const previewable = (page: PageSummary) =>
    !page.deleted && page.status !== 'pending' && !isUncounted(page)

  const loadPreview = useCallback((pageId: number) => {
    getPage(jobId, String(pageId))
      .then((d) => {
        previewCache.current.set(pageId, d)
        if (hoverRef.current === pageId) setPreview(d)
      })
      .catch(() => undefined)
  }, [jobId])

  const previewPage = (page: PageSummary, immediate = false) => {
    if (hoverTimer.current) clearTimeout(hoverTimer.current)
    if (!previewable(page)) return
    hoverTimer.current = window.setTimeout(() => {
      hoverRef.current = page.id
      setHoverId(page.id)
      const cached = previewCache.current.get(page.id)
      setPreview(cached ?? null)
      if (!cached) loadPreview(page.id)
    }, immediate ? 0 : 120)
  }


  useEffect(() => {
    redetectPreview(jobId).then(setStale).catch(() => undefined)
    reocrPreview(jobId).then((r) => setReocrCount(r.lines)).catch(() => undefined)
  }, [jobId, job?.status])

  // Language-model readings run outside the job queue, so they have their own progress to
  // poll - and only while something is actually in flight.
  const pollLlm = useCallback(() => {
    getLlmReadStatus(jobId).then(setLlmStatus).catch(() => undefined)
  }, [jobId])

  useEffect(() => {
    pollLlm()
  }, [pollLlm])

  useEffect(() => {
    if (!llmStatus?.active) return
    setLlmDismissed(false)
    const timer = window.setInterval(pollLlm, 1500)
    return () => window.clearInterval(timer)
  }, [llmStatus?.active, pollLlm])

  // Which look for a run is the latest. A reload supersedes any look still under way, and
  // a look that answers after a newer one would compare old counters with newer ones.
  const latestLook = useRef(0)
  const [reviewBump, setReviewBump] = useState(0)

  const refetch = useCallback(() => {
    latestLook.current += 1
    getJob(jobId, { pages: false }).then(setJob).catch((e: Error) => setError(e.message))
    loadRowsRef.current()
    setReviewBump((n) => n + 1)
    // What a purge would actually free. Deleted rows outlive a purge, so counting them
    // instead would leave the button offering work that frees nothing.
    if (isAdmin) purgePreview(jobId).then(setPurgeable).catch(() => setPurgeable(null))
    // Whatever made this reload may have changed the pages, so the previews kept of them
    // are dropped and the one on screen is read again.
    previewCache.current.clear()
    if (hoverRef.current !== null) loadPreview(hoverRef.current)
  }, [jobId, isAdmin, loadPreview])

  useEffect(() => {
    let live = true
    getReviewQueue(jobId, maxConf)
      .then((q) => { if (live) setReview(q) })
      .catch((e: Error) => { if (live) setError(e.message) })
    return () => { live = false }
  }, [jobId, maxConf, reviewBump])

  useEffect(() => {
    refetch()
  }, [refetch])

  const active = job !== null && isBusy(job.status)
  // Sent in parts by the client: it waits until the last part is in, then is started.
  const uploading = job?.status === 'uploading'
  const stopped = job?.status === 'error' || job?.status === 'cancelled'
  // Dataset work (editing, checking, sign-off, running models, LLMs, settings, export, test pages)
  // belongs to Editors and up; Managers keep members, deletions, assignments and discarding checked lines.
  const canWork = reaches(job?.my_role, 'editor')
  const canManage = reaches(job?.my_role, 'manager')
  const canCheck = reaches(job?.my_role, 'editor')
  // Both tile tasks share the job page, tile grid, review flags and mask export; only
  // the geometry inside a tile differs, which lives in the editor.
  const isMap = !!job && isTileTask(job.task)
  // Asked once a visit, when the dataset is at rest: a newer model for a step it ran.
  const askedNewer = useRef(false)
  useEffect(() => {
    if (!canWork || isMap || active || uploading || askedNewer.current) return
    askedNewer.current = true
    getNewerModels(jobId).then((r) => setNewerModels(r.offers)).catch(() => undefined)
  }, [jobId, canWork, isMap, active, uploading])
  // A step switched on that has not run on some pages - layout passed them by, or the step
  // was off when they came in - is offered to anyone who can run it there.
  const switchedOn = job ? [job.run_layout, job.run_lines, job.run_ocr].join() : ''
  const pagesTotal = job?.counters.pages_total
  useEffect(() => {
    if (!canWork || isMap || active || uploading || !switchedOn) return setNotRun(null)
    stepsNotRun(jobId).then(setNotRun).catch(() => setNotRun(null))
  }, [jobId, canWork, isMap, active, uploading, switchedOn, pagesTotal])
  const lineJob = job?.task === 'map_lines'
  // Nothing detected the boxes, so the lines are what gets reviewed and counted.
  const noLayout = !!job && !isMap && !job.run_layout
  // Which columns this dataset has at all is decided by what it is - a map dataset has no
  // OCR to report - and the picker below only hides within that set.
  const available = lineJob ? LINE_COLUMNS
    : isMap ? MAP_COLUMNS
    : noLayout ? NO_LAYOUT_COLUMNS : TEXT_COLUMNS
  // A Type column is noise where every page is text and none is offered as blank.
  const typesInUse = Object.entries(chipCounts).some(([key, n]) =>
    n > 0 && (key === 'found-nothing' || (key.startsWith('type:') && key !== `type:${TEXT_PAGE_TYPE}`)))
  // Whose pages they are says something once some are handed out, which leaves some unassigned
  // fewer than all - for an annotator too, whose view holds their own and nobody's.
  const assignmentsInUse = 'unassigned' in chipCounts && chipCounts.unassigned < (chipCounts.all ?? 0)
  const reviewsInUse = ['handed-in', 'sent-back', 'signed-off'].some((key) => (chipCounts[key as PageFilter] ?? 0) > 0)
  const columns = available.filter((c) => !hiddenColumns.includes(c.key) && (c.key !== 'type' || typesInUse)
    && (c.key !== 'assignee' || assignmentsInUse) && (c.key !== 'review' || reviewsInUse)
    && (c.key !== 'cer' || !!job?.accuracy))

  const startReview = () =>
    review?.total && navigate(`/jobs/${jobId}/pages/${review.lines[0].page_id}?review=${maxConf}`)
  // Offered exactly when the buttons are: a map dataset has neither, and there is nothing
  // to review until something is flagged.
  useCommand('transcript', () => navigate(`/jobs/${jobId}/transcript`), !isMap)
  useCommand('review', startReview, !isMap && !!review?.total)

  // jobs.line_width is export-only — it decides how wide polylines are stroked into the
  // mask PNGs and changes nothing on screen — so it lives beside the export buttons, and
  // is committed on blur/Enter rather than per keystroke: typing "12" would otherwise
  // PATCH "1" on the way, and a momentarily empty field is not a width at all.
  const [widthDraft, setWidthDraft] = useState('')
  const jobLineWidth = job?.line_width
  useEffect(() => {
    if (jobLineWidth !== undefined) setWidthDraft(String(jobLineWidth))
  }, [jobLineWidth])

  const commitLineWidth = () => {
    if (jobLineWidth === undefined) return
    const typed = widthDraft.trim()
    const parsed = Number(typed)
    // Blanking the field means "never mind", not width 0 - snap back to what the job has.
    if (!typed || !Number.isFinite(parsed)) return setWidthDraft(String(jobLineWidth))
    const next = Math.min(25, Math.max(1, Math.round(parsed)))
    setWidthDraft(String(next))
    if (next === jobLineWidth) return
    setJob((p) => (p ? { ...p, line_width: next } : p))
    setLineWidth(jobId, next).catch((err: Error) => {
      setError(err.message)
      setJob((p) => (p ? { ...p, line_width: jobLineWidth } : p))
      setWidthDraft(String(jobLineWidth))
    })
  }

  // The hover preview must colour regions from the job's own editable palette, exactly as
  // the tile editor does — deriving a colour from the class name instead would disagree
  // with the editor and would not follow a recolour.
  const [mapClasses, setMapClasses] = useState<MapClass[]>([])
  useEffect(() => {
    if (!isMap) return setMapClasses([])
    getJobMapClasses(jobId).then(setMapClasses).catch(() => setMapClasses([]))
  }, [isMap, jobId])
  const regionColor = useCallback(
    (r: Region) => {
      const c = mapClasses.find((k) => k.id === r.class_id)?.color
      // Before the palette loads (or for a class removed from the job) fall back to the
      // name hash rather than flashing a wrong solid colour.
      return c ? `rgb(${c[0]}, ${c[1]}, ${c[2]})` : classColor(r.class_name)
    },
    [mapClasses],
  )

  // A run can be started from another tab, by someone else or over the API. While idle,
  // look for one as often as the dataset list does; finding one opens the stream below.
  // A one-page run is over between two looks, so the look compares what a run leaves
  // behind - the counters - and not only whether one is under way right now.
  // Read through a ref, so a look that finds news does not restart the poll with it.
  const idleState = job && !active ? runState(job) : null
  const idleStateRef = useRef(idleState)
  useEffect(() => {
    idleStateRef.current = idleState
  }, [idleState])
  const lookForRun = useCallback(() => {
    const look = ++latestLook.current
    getJob(jobId, { pages: false })
      .then((next) => { if (look === latestLook.current && runState(next) !== idleStateRef.current) refetch() })
      .catch(() => undefined)
  }, [jobId, refetch])
  usePolling(lookForRun, 5000, idleState !== null)

  // How many pages the stream last said were in, so an event can tell the count moved.
  const ingested = useRef<number | undefined>(undefined)
  const jobIngested = job?.counters.pages_ingested
  useEffect(() => {
    ingested.current = jobIngested
  }, [jobIngested])

  useEffect(() => {
    if (!active) return
    const es = new EventSource(jobEventsUrl(jobId))
    let closed = false
    // An ingest moves the count several times a second. The table follows the first move
    // at once and then at most once per INGEST_REFRESH_MS, with a read after the last.
    let lastRead = 0
    let trailing: number | undefined
    let retryTimer: number | undefined
    const readSoon = () => {
      if (trailing !== undefined) return
      const read = () => {
        trailing = undefined
        lastRead = Date.now()
        refetch()
      }
      const wait = lastRead + INGEST_REFRESH_MS - Date.now()
      if (wait <= 0) read()
      else trailing = window.setTimeout(read, wait)
    }
    es.onmessage = (e) => {
      const ev = JSON.parse(e.data) as JobEvent
      const moved = ingested.current !== undefined && ev.counters.pages_ingested !== ingested.current
      ingested.current = ev.counters.pages_ingested
      setJob((prev) => (prev ? { ...prev, status: ev.status, phase: ev.phase, counters: ev.counters } : prev))
      // The run is over and the stream with it: what it wrote is in the rows now.
      if (!isBusy(ev.status)) {
        closed = true
        es.close()
        window.clearTimeout(trailing)
        refetch()
      } else if (moved) {
        readSoon()
      }
    }
    es.onerror = () => {
      if (closed) return
      closed = true
      es.close()
      refetch()
      retryTimer = window.setTimeout(() => setSseRetry((n) => n + 1), 2000)
    }
    return () => {
      closed = true
      es.close()
      window.clearTimeout(trailing)
      window.clearTimeout(retryTimer)
    }
  }, [jobId, active, sseRetry, refetch])

  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: 'idx', dir: 1 })
  const toggleSort = (key: SortKey) =>
    setSort((prev) => ({ key, dir: prev.key === key && prev.dir === 1 ? -1 : 1 }))

  // The whole-document transcriptions the pages are cut against. Removing the last one
  // takes the stretches it left on the pages with it, where a cut had left any.
  const loadDocuments = useCallback((wasCut = false) => {
    if (isMap) return
    listDocuments(jobId).then(({ documents: held }) => {
      setDocuments(held)
      if (wasCut && held.length === 0) cutReference(jobId).then(refetch).catch((e: Error) => setError(e.message))
    }).catch(() => setDocuments([]))
  }, [jobId, isMap, refetch])
  useEffect(() => loadDocuments(), [loadDocuments])
  const [searchParams, setSearchParams] = useSearchParams()
  const assignees = useMemo(
    () => Object.keys(chipCounts).filter((key) => key.startsWith('assigned:')).map((key) => key.slice('assigned:'.length)),
    [chipCounts])
  const filters = useMemo(
    () => pageFilters(isMap, noLayout, documents.length > 0, pageTypes, assignees)
      .filter((f) => canWork || !f.editorsOnly),
    [isMap, noLayout, canWork, documents.length, pageTypes, assignees])
  // A run's pages come from its history rather than from a chip of their own.
  const runFilter: PageFilterDef | null = /^run:\d+$/.test(searchParams.get('filter') ?? '')
    ? { key: searchParams.get('filter') as PageFilter, label: 'Last changed by a run' } : null
  const filter = runFilter ?? filters.find((f) => f.key === searchParams.get('filter')) ?? filters[0]
  const setFilter = (key: PageFilter) =>
    setSearchParams((prev) => withParam(prev, 'filter', key === 'all' ? '' : key), { replace: true })
  // The box keeps its own value, so typing asks once it stops rather than on every key.
  const search = searchParams.get('q') ?? ''
  const [typed, setTyped] = useState(search)
  const searchWrite = useRef<number | undefined>(undefined)
  useEffect(() => setTyped(search), [search])
  useEffect(() => () => window.clearTimeout(searchWrite.current), [])
  const setSearch = (value: string, wait = 250) => {
    setTyped(value)
    window.clearTimeout(searchWrite.current)
    searchWrite.current = window.setTimeout(
      () => setSearchParams((prev) => withParam(prev, 'q', value.trim()), { replace: true }), wait)
  }

  const fetchRows = useCallback((offset: number, limit: number) => listPageRows(jobId, {
    filter: filter.key as PageFilterKey,
    // Only map jobs have this column, and it counts: sort by the count, not by the
    // per-shape reviewed ratio the server's 'regions' key still ranks by.
    sort: (sort.key === 'regions' ? 'regions-total' : sort.key) as PageSort,
    desc: sort.dir === -1,
    offset,
    limit,
    search: search || undefined,
  }), [jobId, filter.key, sort.key, sort.dir, search])

  /** Runs one request for the table's rows, and applies its answer only if no newer one
   *  has started since. A read that is lost or fails is asked again, ever more slowly,
   *  until it answers - and one that does not answer at all is given up after
   *  ROWS_TIMEOUT_MS and asked again: nothing else would read the rows of a dataset that is
   *  not running, and its table would go on saying it has no pages. */
  const requestRows = useCallback((fetch: () => Promise<PageRows>, apply: (answer: PageRows) => void) => {
    const request = ++rowsRequest.current
    window.clearTimeout(rowsRetry.current)
    setRowsLoading(true)
    const attempt = (wait: number) => withinTime(fetch(), ROWS_TIMEOUT_MS)
      .then((answer) => {
        if (request !== rowsRequest.current) return
        for (const row of answer.rows) seenRows.current.set(row.id, row)
        apply(answer)
        setMatched(answer.matched)
        setChipCounts(answer.counts)
        setRowsLoading(false)
      })
      .catch((e: Error) => {
        if (request !== rowsRequest.current) return
        setError(e.message)
        if (!worthRetrying(e)) return setRowsLoading(false)
        rowsRetry.current = window.setTimeout(() => attempt(Math.min(wait * 2, ROWS_RETRY_MAX_MS)), wait)
      })
    attempt(ROWS_RETRY_MS)
  }, [])

  useEffect(() => () => {
    rowsRequest.current += 1
    window.clearTimeout(rowsRetry.current)
  }, [])

  /** The table's rows, as deep as it has been walked. Reloaded after anything that edits
   *  pages - a deleted page has to leave the Deleted chip's count as well as the row it
   *  was on. */
  // Held in a ref so `refetch`, which is defined above and used by a dozen handlers, can
  // reload the rows without either of them having to depend on the other's identity - and
  // without capturing the filter and ordering as they were when it was created.
  const loadRowsRef = useRef<() => void>(() => {})

  const loadRows = useCallback(() => {
    requestRows(() => fetchWindow(fetchRows, shown.current, PAGE_SIZE), (answer) => setRows(answer.rows))
  }, [fetchRows, requestRows])

  // A filter or an ordering change starts at the top again; asking for the same deep
  // slice of a different set would land somewhere arbitrary.
  useEffect(() => {
    shown.current = PAGE_SIZE
    loadRowsRef.current = loadRows
    loadRows()
  }, [loadRows])

  /** The next screenful, appended rather than everything above it fetched again. */
  const showMore = () => {
    const offset = rows.length
    shown.current = offset + PAGE_SIZE
    requestRows(() => fetchRows(offset, PAGE_SIZE), (answer) => setRows((prev) => appendRows(prev, answer.rows)))
  }


  // Filtering and ordering happen in the database. Doing either here would page through
  // the wrong set - the first screenful of unreviewed pages is not the unreviewed pages
  // of the first screenful.
  const pages = rows

  const actionClass = buttonClass({ variant: 'outline', size: 'xs' })
  const canAppend = reaches(job?.my_role, 'editor') && !active

  // Map jobs have no transcriptions, so a .txt only rides along for text datasets.
  const acceptRe = isMap ? /\.(jpe?g|png|tiff?|bmp|webp)$/i : /\.(jpe?g|png|tiff?|bmp|webp|pdf|txt)$/i

  const addFiles = async (list: FileList | File[]) => {
    const files = Array.from(list).filter((f) => acceptRe.test(f.name))
    if (!files.some((f) => !/\.txt$/i.test(f.name))) {
      setError('no image or PDF files in drop')
      return
    }
    setError(null)
    setUpload({ loaded: 0, total: files.reduce((sum, f) => sum + f.size, 0) })
    try {
      await uploadPages(jobId, files, (loaded, total) => setUpload({ loaded, total }), addAsTest ?? undefined)
      refetch()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setUpload(null)
    }
  }
  // Counted over every page, not the filtered view: a selection made before switching
  // filter still decides which bulk actions apply.
  const known = (id: number) => seenRows.current.get(id)
  const selectedDeleted = [...selected].filter((id) => known(id)?.deleted).length
  const selectedPages = useMemo(
    () => [...selected].map(known).filter((p): p is PageSummary => !!p && !p.deleted),
    // seenRows is a ref, so it is the selection changing that matters here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [selected, rows])
  const selectedLive = selectedPages.length
  // Nothing left to mark means the button's job is to unmark instead - see bulkLayoutChecked.
  const allChecked = selectedLive > 0 && selectedPages.every((p) => p.layout_checked)
  const allTest = selectedLive > 0 && selectedPages.every((p) => p.is_test)
  const loadPageTypes = useCallback(() => {
    if (!isMap) listPageTypes(jobId).then((found) => setPageTypes(found.types)).catch(() => setPageTypes([]))
  }, [jobId, isMap])
  useEffect(() => loadPageTypes(), [loadPageTypes])
  const typeName = (typeId: number) => pageTypes.find((type) => type.id === typeId)?.name
  // Loaded once a Manager has pages selected, which is when the bar offers to hand them out.
  const { assignable } = useAssignments(jobId, canManage && !isMap && selected.size > 0)
  const assignTo = (assignee: string | null) => {
    // A duplicate or unreadable scan is no one's work, so it is not handed out.
    const handed = selectedPages.filter((p) => !isUncounted(p))
    assignPages(jobId, assignee, { page_ids: handed.map((p) => p.id) })
      .then(() => {
        refetch()
        setNotice(`${plural(handed.length, 'page')} ${assignee ? `handed to ${assignee}` : 'taken back'}.`)
      })
      .catch((e: Error) => setError(e.message))
  }
  const setTypeOf = (pageIds: number[], typeId: number) =>
    setPagesType(jobId, pageIds, typeId).then(() => { refetch(); loadPageTypes() }).catch((e: Error) => setError(e.message))

  const toggleRow = (page: PageSummary, shift: boolean) => {
    setSelected((prev) => {
      const next = new Set(prev)
      // Range runs over the sorted view, which is what the user actually sees.
      const from = anchor === null ? -1 : pages.findIndex((p) => p.id === anchor)
      const to = pages.findIndex((p) => p.id === page.id)
      if (shift && from !== -1 && to !== -1) {
        const [lo, hi] = from < to ? [from, to] : [to, from]
        for (let i = lo; i <= hi; i++) next.add(pages[i].id)
        return next
      }
      if (next.has(page.id)) next.delete(page.id)
      else next.add(page.id)
      return next
    })
    if (!shift) setAnchor(page.id)
  }

  // One phase over the ticked pages - the ones layout found nothing on, usually. The
  // dataset is queued once, and a page the phase has nothing to do on is reported rather
  // than failing the rest.
  const runOnSelection = async (phase: PagePhase) => {
    try {
      const outcome = await runPagesPhase(jobId, phase, selectedPages.map((p) => p.id))
      setSelected(new Set())
      refetch()
      const [first] = outcome.skipped
      setNotice(`${PHASE_LABELS[phase]} queued for ${outcome.pages} page`
        + `${outcome.pages === 1 ? '' : 's'}`
        + `${first ? `. ${outcome.skipped.length} left alone: ${first.reason}` : '.'}`)
    } catch (e) {
      setError((e as Error).message)
    }
  }

  const bulkDelete = async (deleted: boolean) => {
    try {
      await setPagesDeleted(jobId, [...selected], deleted)
      // The rows leave the current filter, so a selection pointing at them would only
      // arm actions on pages the user can no longer see.
      setSelected(new Set())
      refetch()
    } catch (e) {
      setError((e as Error).message)
    }
  }

  // Marking a selection that is already fully marked used to be a click that did nothing,
  // so it undoes instead. A partial selection still only ever marks: the unmarked pages
  // flip and the already-marked ones are left alone, since "finish the rest" is what
  // picking a mixed range means - toggling each page individually would undo half of it.
  const bulkLayoutChecked = async () => {
    const next = !allChecked
    const targets = selectedPages.filter((p) => p.layout_checked !== next)
    // One after another so a hundred selections do not contend on SQLite's writer lock at once;
    // every page is still attempted so one refusal leaves the rest saved.
    let refused: unknown = null
    for (const target of targets) {
      try {
        await setPageLayoutChecked(target.id, next)
      } catch (e) {
        refused ??= e
      }
    }
    refetch()
    if (refused) setError((refused as Error).message)
  }

  // As with the layout flag: a selection already all test pages is unmarked instead.
  const markTest = async (pageIds: number[] | null, test: boolean) => {
    try {
      const counts = await markTestPages(jobId, pageIds, test)
      setJob((j) => (j ? { ...j, new_pages_test: counts.new_pages_test } : j))
      refetch()
    } catch (e) {
      setError((e as Error).message)
    }
  }

  const onCancel = async () => {
    try {
      await cancelJob(jobId)
      refetch()
    } catch (e) {
      setError((e as Error).message)
    }
  }

  const onResume = async () => {
    try {
      await resumeJob(jobId)
      refetch()
    } catch (e) {
      setError((e as Error).message)
    }
  }

  // Building the zip takes as long as the job is large, so the button says so and stops
  // taking clicks; anything the server refuses is reported here like any other action.
  // `fused` picks the variant, and each variant tracks its own busy state so one running
  // export does not blank out the other button's label.
  const downloadMasks = async (fused: boolean) => {
    const setBusy = fused ? setDownloadingFullMaps : setDownloadingMasks
    setBusy(true)
    setError(null)
    try {
      await downloadMaskSet(jobId, fused)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  // The preview opens on the first page rather than on an empty panel telling you to
  // hover something. Once a page is chosen it stays chosen, so moving the mouse away
  // does not empty the pane you were reading from.
  useEffect(() => {
    if (hoverId !== null) return
    const first = pages.find(previewable)
    if (first) previewPage(first, true)
    // Only ever seeds; `pages` changing under a filter must not steal a chosen page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pages.length, hoverId])

  // Arrow keys walk the previewed page down the visible list, so a volume can be looked
  // through without a click each. The table's own rows stay the thing that opens a page.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
      const target = e.target as HTMLElement | null
      if (target && target.id !== PAGE_SEARCH && /input|textarea|select/i.test(target.tagName)) return
      const shown = pages.filter(previewable)
      if (!shown.length) return
      const at = shown.findIndex((p) => p.id === hoverId)
      const next = shown[Math.min(shown.length - 1, Math.max(0, at + (e.key === 'ArrowDown' ? 1 : -1)))]
      if (!next || next.id === hoverId) return
      e.preventDefault()
      previewPage(next, true)
      document.querySelector(`[data-page-row="${next.id}"]`)?.scrollIntoView({ block: 'nearest' })
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  if (!job) {
    // A dataset that is gone, or was never this caller's to see, comes back as a bare
    // "Not Found" from the API - which on an otherwise empty page tells nobody anything.
    const missing = error === 'Not Found'
    return (
      <div className={widePageShell}>
        {error ? (
          <div className="text-sm">
            <p className="text-danger">
              {missing
                ? 'That dataset does not exist, or it is not shared with you.'
                : error}
            </p>
            <Link to="/" className="mt-2 inline-block text-accent-ink underline underline-offset-2">
              Back to the datasets
            </Link>
          </div>
        ) : (
          <p className="text-sm text-ink-subtle">Loading…</p>
        )}
      </div>
    )
  }

  const hoverPage = hoverId === null ? null : seenRows.current.get(hoverId) ?? null


  const badge = (text: string) => (
    <span className="rounded bg-ok/10 px-1.5 py-0.5 text-[11px] font-medium text-ok">
      {text}
    </span>
  )
  const ratioBadge = (checked: number, total: number, title?: string) =>
    total > 0 ? (
      <span
        title={title}
        className={`rounded px-1.5 py-0.5 text-[11px] font-medium ${
          checked === total
            ? 'bg-ok/10 text-ok'
            : 'text-ink-muted'
        }`}
      >
        {checked}/{total}
      </span>
    ) : null

  const pageHref = (page: PageSummary) => `/jobs/${jobId}/${isMap ? 'tiles' : 'pages'}/${page.id}`

  const statusCell = (status: string, layoutSkipped?: boolean) => {
    if (!job) return null
    const { label, failed } = pageStatus(status, job, layoutSkipped)
    return failed ? <FailedPageStatus label={label} error={job.error} />
      : <span data-status={status} title={LEFT_OUT[status]} className="text-ink-muted">{label}</span>
  }

  const renderCell = (key: SortKey, page: PageSummary) => {
    switch (key) {
      case 'idx':
        return <span className="text-ink-muted">{page.idx + 1}</span>
      case 'assignee': {
        // A double-keyed page has two keyers (#37).
        const keyers = [page.assignee, page.second_assignee].filter((name): name is string => !!name)
        return keyers.length > 0 ? (
          <span className="inline-flex min-w-0 max-w-36 items-center gap-1.5" title={keyers.join(', ')}>
            <span className="flex shrink-0 -space-x-1">
              {keyers.map((name) => <Avatar key={name} name={name} size="xs" className="ring-1 ring-surface" />)}
            </span>
            <span data-testid="page-assignee" className="truncate">
              {keyers.map((name) => (name === user ? 'You' : name)).join(', ')}
            </span>
          </span>
        ) : null
      }
      case 'review':
        return page.review ? (
          <Badge tone={REVIEW_SHOWN[page.review].tone} data-testid="page-review" data-state={page.review}
                 title={page.review_note ?? undefined}>
            {REVIEW_SHOWN[page.review].label}
          </Badge>
        ) : null
      case 'filename':
        return (
          <span className="inline-flex max-w-full items-center gap-1.5">
            {/* The row opens the page on a click; the name is the way in by keyboard. */}
            <Link to={pageHref(page)} onClick={(e) => e.stopPropagation()}
                  className={`truncate hover:underline ${page.deleted ? 'line-through' : ''}`}>
              {page.filename}
            </Link>
            <NoteTag note={page.note} title={page.filename} canEdit={canWork} compact onSave={async (text) => {
              const note = await setPageNote(page.id, text)
              refetch()
              return note
            }} />
            <PresenceAvatars entries={onPage(page.id)} />
          </span>
        )
      case 'type':
        if (page.page_type != null && page.page_type !== TEXT_PAGE_TYPE) {
          return <Badge data-testid="page-type-tag">{typeName(page.page_type)}</Badge>
        }
        return page.blank_offer && canWork ? (
          <ChipButton data-testid="blank-offer"
                      title="Line detection found nothing here. Mark it as this type, which a run reads no text on."
                      onClick={(e) => { e.stopPropagation(); setTypeOf([page.id], BLANK_PAGE_TYPE) }}>
            {typeName(BLANK_PAGE_TYPE) ?? 'Blank'}?
          </ChipButton>
        ) : null
      case 'dimensions':
        return (
          <span className="text-ink-muted">
            {page.width && page.height ? `${page.width} × ${page.height}` : '-'}
          </span>
        )
      case 'status':
        return page.deleted ? (
          <span className="rounded bg-raised px-1.5 py-0.5 text-[11px] font-medium text-ink-muted">
            deleted
          </span>
        ) : (
          statusCell(page.status, page.layout_skipped)
        )
      case 'layout':
        return page.layout_checked ? badge(isMap ? 'reviewed' : 'complete') : null
      case 'lines':
        return page.lines_checked ? badge('complete') : null
      case 'checked':
        // Lines, whatever the dataset is shaped like: this column is about text that was
        // read and reviewed, and a region is neither. How the boxes stand is on hover.
        return ratioBadge(page.lines_reviewed, page.lines_total, noLayout ? undefined
          : `${page.elements_checked}/${page.elements_total} regions with every line reviewed`)
      case 'regions': {
        // A plain count: maps are reviewed per tile (the Reviewed column), not shape by
        // shape. An empty cell keeps reading as "nobody has touched this tile".
        const total = page.regions_total ?? 0
        return total > 0 ? (
          <span className="rounded px-1.5 py-0.5 text-[11px] font-medium text-ink-muted">
            {total}
          </span>
        ) : null
      }
      case 'cer':
        return typeof page.cer === 'number' ? (
          <span className="tabular-nums text-ink-muted"
                title={`WER ${percent(page.wer ?? 0)} over ${plural(page.scored_lines ?? 0, 'checked line')}`}>
            {percent(page.cer)}
          </span>
        ) : (
          <span className="text-ink-subtle">-</span>
        )
      case 'confidence':
        return page.min_confidence !== null ? (
          <span className="inline-flex items-center gap-1 whitespace-nowrap">
            <span title="Worst line on the page"
                  className={`rounded px-1.5 py-0.5 text-[11px] font-medium ${confBadgeClass(page.min_confidence)}`}>
              {Math.round(page.min_confidence * 100)}%
            </span>
            <span title="Average over the page's lines"
                  className={`rounded border px-1.5 py-0.5 text-[11px] font-medium ${confOutlineClass(page.avg_confidence)}`}>
              ø {Math.round((page.avg_confidence ?? 0) * 100)}%
            </span>
          </span>
        ) : (
          <span className="text-ink-subtle">-</span>
        )
      case 'test':
        return canWork ? (
          <TestPageSwitch
            compact
            on={!!page.is_test}
            data-testid="page-test"
            aria-label={`Test page: ${page.filename}`}
            onClick={(e) => {
              e.stopPropagation()
              markTest([page.id], !page.is_test)
            }}
          />
        ) : page.is_test ? (
          <TestDataChip data-testid="page-test">Test</TestDataChip>
        ) : null
      case 'llm': {
        const models = page.llm_models ?? 0
        return models > 0 ? (
          <span
            data-testid="page-llm-models"
            title={`${models} language model${models === 1 ? '' : 's'} have read this page`}
            className="rounded bg-accent-wash px-1.5 py-0.5 text-[11px] font-medium text-accent-ink"
          >
            {models}
          </span>
        ) : null
      }
    }
  }

  return (
    <div
      className={widePageShell}
      onDragEnter={(e) => {
        if (!canAppend || !e.dataTransfer.types.includes('Files')) return
        e.preventDefault()
        dragDepth.current++
        setDragging(true)
      }}
      onDragOver={(e) => {
        if (dragging) e.preventDefault()
      }}
      onDragLeave={() => {
        if (!dragging) return
        dragDepth.current--
        if (dragDepth.current <= 0) {
          dragDepth.current = 0
          setDragging(false)
        }
      }}
      onDrop={(e) => {
        if (!dragging) return
        e.preventDefault()
        dragDepth.current = 0
        setDragging(false)
        addFiles(e.dataTransfer.files)
      }}
    >
      {dragging && (
        <div className="pointer-events-none fixed inset-0 z-40 flex items-center justify-center bg-accent/10">
          <div className="rounded-md border-2 border-dashed border-accent bg-surface px-6 py-4 text-sm font-medium text-accent-ink shadow-lg">
            Drop to add pages to "{job.name}"
          </div>
        </div>
      )}
      {/* One row per kind: what can be done, what the dataset is, where it stands, and
          the ways into it. */}
      <header className={`mb-3 phone:mb-2 border-b border-line ${isMap ? 'pb-2' : ''}`}>
        <div className="flex flex-wrap items-start gap-x-3 gap-y-2">
          <div className="min-w-0 flex-1 max-md:basis-full">
            <h1 className="break-words font-serif text-xl font-semibold phone:text-lg phone:leading-6">{job.name}</h1>
            <p data-testid="job-meta" className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-ink-muted">
              <Avatar name={job.owner} size="xs" />
              <span title="Owner">{job.owner}</span>
              <MetaDot />
              <span>{plural(job.pages_live ?? 0, isMap ? 'map tile' : 'page')}</span>
              {job.iiif_source && <><MetaDot /><IiifSourceFacts source={job.iiif_source} /></>}
              {(job.counters.gt_total ?? 0) > 0 && (<>
                <MetaDot />
                <span title="Transcription lines matched to recognized lines">
                  transcriptions {job.counters.gt_matched ?? 0}/{job.counters.gt_total}
                </span>
              </>)}
              {(job.note || canWork) && <MetaDot />}
              <NoteTag note={job.note} title={job.name} canEdit={canWork} addable inline onSave={async (text) => {
                const note = await setJobNote(jobId, text)
                setJob((p) => (p ? { ...p, note } : p))
                return note
              }} />
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {!isMap && (
              <div role="group" aria-label="Review"
                   className={`flex shrink-0 items-center overflow-hidden rounded border ${review?.total ? 'border-accent' : 'border-line-strong'}`}>
                <button
                  onClick={startReview}
                  disabled={!review?.total}
                  title="Walk every unchecked line below the confidence threshold"
                  className="bg-accent px-2.5 py-1 text-xs font-medium text-on-accent hover:brightness-110 disabled:cursor-default disabled:bg-surface disabled:text-ink-subtle disabled:hover:brightness-100"
                >
                  {review ? <>Review {review.total} <span className="phone:sr-only">flagged</span></> : 'Review…'}
                </button>
                <select
                  value={maxConf}
                  onChange={(e) => {
                    const next = Number(e.target.value)
                    setMaxConf(next)
                    setReviewConf(next)
                  }}
                  title="Confidence threshold"
                  className="cursor-pointer self-stretch border-l border-line-strong bg-surface pl-1.5 pr-0.5 text-xs text-ink-muted"
                >
                  {REVIEW_THRESHOLDS.map((t) => (
                    <option key={t} value={t}>
                      &lt;{Math.round(t * 100)}%
                    </option>
                  ))}
                </select>
              </div>
            )}
            {/* Everything right of here is Editor and up: running, exporting, settings. */}
            {canWork && <span className="phone:hidden"><BarDivider /></span>}
            {canWork && uploading && (
              <Button
                size="xs"
                data-testid="start-job"
                onClick={() => startJob(jobId).then(refetch).catch((e: Error) => setError(e.message))}
                title="This dataset was uploaded in parts and waits for the rest. Start it once every part is in."
              >
                Start processing
              </Button>
            )}
            {canWork && active && (
              <Button size="xs" onClick={onCancel} className="border-warn/40 text-warn hover:border-warn">
                Cancel
              </Button>
            )}
            {canWork && stopped && (
              <Button size="xs" data-testid="resume-job" onClick={onResume}
                      title="Queue it again as it stands: each step finishes what is still waiting, and nothing is discarded">
                {job.status === 'error' ? 'Try again' : 'Continue'}
              </Button>
            )}
            <ActionMenu
              testId="dataset-run"
              title="Run models on the whole dataset"
              trigger={<><PlayIcon /> Run</>}
              caret
              actions={[
                ...(canWork && !active && !uploading && !isMap && reocrCount > 0 ? [{
                  label: `Re-read ${plural(reocrCount, 'line')}`,
                  hint: 'Edited or newly drawn since they were last read',
                  testId: 'reocr-run',
                  pending: reocrCount,
                  onSelect: () => reocr(jobId).then(refetch).catch((e: Error) => setError(e.message)),
                }] : []),
                ...(canWork && !active && !isMap && stale?.elements ? [{
                  label: `Re-detect lines in ${plural(stale.elements, 'box', 'boxes')}`,
                  hint: 'Boxes whose shape changed since their lines were found',
                  testId: 'redetect-open',
                  pending: stale.elements,
                  onSelect: () => setRedetectOpen(true),
                }] : []),
                ...(canWork && !active && !uploading && !isMap ? [{
                  label: 'Re-run phases…',
                  hint: 'Run layout, lines, OCR or alignment again on every page',
                  testId: 'rerun-open',
                  onSelect: () => { setRerunOnMissing(false); setRerunOpen(true) },
                }] : []),
                ...(canWork && !isMap ? [{
                  label: 'Transcribe with LLMs…',
                  hint: 'Language models read the pages, and their reading is matched to the lines',
                  testId: 'llm-read-open',
                  onSelect: () => { setLlmPages(undefined); setLlmOpen(true) },
                }] : []),
                ...(canWork && !active && !isMap && documents.length > 0 ? [{
                  label: 'Cut the documents again',
                  hint: 'Place each page\'s stretch of the documents anew, as after reading',
                  testId: 'corpus-cut',
                  onSelect: () => cutReference(jobId).then((outcome) => {
                    setNotice(`Cut ${plural(outcome.documents, 'document')} onto ${outcome.placed} of `
                      + `${plural(outcome.pages, 'page')}${outcome.unanchored
                        ? `; ${outcome.unanchored} matched no line` : ''}.`)
                    refetch()
                  }).catch((e: Error) => setError(e.message)),
                }] : []),
                ...(canWork && !isMap ? [{
                  label: 'Check transcriptions…',
                  hint: 'A model reads the checked lines, and those that look nothing like their text are listed',
                  testId: 'check-open',
                  onSelect: () => setCheckOpen(true),
                }] : []),
              ]}
            />
            {isMap ? (
              <>
                {isAdmin && !active && (
                  <Button
                    onClick={() => setRepredictOpen(true)}
                    title="Re-run the segmentation model, keeping any annotations you edited"
                  >
                    Re-predict
                  </Button>
                )}
                {/* Only polylines are stroked; a polygon job's masks are filled areas, so
                    the width would steer nothing there. Shown only to those who may change
                    it - an input that always 403s is worse than no input. */}
                {lineJob && canWork && (
                  <label
                    className="flex items-center gap-1.5 text-sm text-ink-muted"
                    title="Stroke width in pixels traced lines are rasterized with in exported masks. The JSON sidecar always keeps the exact coordinates."
                  >
                    Line width
                    <input
                      data-testid="job-line-width"
                      type="number"
                      min={1}
                      max={25}
                      step={1}
                      value={widthDraft}
                      onChange={(e) => setWidthDraft(e.target.value)}
                      onBlur={commitLineWidth}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') e.currentTarget.blur()
                      }}
                      className="w-14 rounded border border-line-strong bg-surface px-1.5 py-1 text-sm text-ink focus-visible:border-accent focus:outline-none"
                    />
                  </label>
                )}
                {/* The title lives on the wrapper: a disabled button takes no pointer
                    events, so its own tooltip would never appear — and "why is this off"
                    is exactly what needs saying then. */}
                {!canWork ? null : exportBlocked(job, user) ? (
                  <span data-testid="export-blocked" className="text-xs text-ink-muted"
                        title={`Ask ${job.owner} for a copy`}>
                    Exports are kept to its creator
                  </span>
                ) : (<>
                <span title={job.tiles_reviewed
                  ? 'Download class-index mask PNGs + geometry JSON for reviewed tiles'
                  : 'Nothing to export yet - mark tiles reviewed in the tile editor first'}>
                  <Button
                    size="xs"
                    disabled={!job.tiles_reviewed || downloadingMasks}
                    onClick={() => downloadMasks(false)}
                  >
                    {downloadingMasks ? 'Preparing…' : 'Masks (zip)'}
                  </Button>
                </span>
                {/* Only a job that cut its own tiles can put them back: tiles uploaded
                    ready-made carry no source map to fuse them into. */}
                {job.run_tile && (
                  <span title={job.tiles_reviewed
                    ? 'Download one mask per source map, reviewed tiles stitched back into place'
                    : 'Nothing to export yet - mark tiles reviewed in the tile editor first'}>
                    <Button
                      size="xs"
                      disabled={!job.tiles_reviewed || downloadingFullMaps}
                      onClick={() => downloadMasks(true)}
                    >
                      {downloadingFullMaps ? 'Preparing…' : 'Full maps (zip)'}
                    </Button>
                  </span>
                )}
                </>)}
                {isAdmin && (
                  <Button onClick={() => setMaskOpen(true)} title="Write the mask set to a directory on the server">
                    Export to server
                  </Button>
                )}
              </>
            ) : canWork && (
              <div className="relative">
                <Button
                  size="xs"
                  {...menuTrigger(exportOpen)}
                  onClick={(e) => {
                    e.stopPropagation()
                    setExportOpen((v) => !v)
                  }}
                >
                  <DownloadIcon /> <span className="phone:sr-only">Export</span> <CaretIcon />
                </Button>
                {exportOpen && (
                  <div className={`absolute right-0 top-full z-10 mt-1 overflow-hidden ${popoverChrome}`}>
                    {exportBlocked(job, user)
                      ? <ExportBlockedNote owner={job.owner} />
                      : <ExportMenu jobId={jobId} iiif={!!job.iiif_source} onPicked={() => setExportOpen(false)} />}
                  </div>
                )}
              </div>
            )}
            <ActionMenu
              testId="dataset-more"
              label="More actions"
              title="Layout classes, language model readings and clean-up"
              trigger={<KebabIcon />}
              actions={[
                ...(canWork && !isMap ? [{
                  label: 'Layout classes…',
                  hint: 'Their names, colours, and which are containers',
                  testId: 'layout-classes',
                  onSelect: () => setClassesOpen(true),
                }, {
                  label: 'Page types…',
                  hint: 'Cover, blank and the rest, and which steps a run takes on each',
                  testId: 'page-types',
                  onSelect: () => setPageTypesOpen(true),
                }] : []),
                ...(canManage && !isMap ? [{
                  label: 'Assign pages…',
                  hint: 'Hand pages or ranges to the people of this dataset',
                  testId: 'assign-pages',
                  onSelect: () => setAssigning(''),
                }] : []),
                ...(canWork && !isMap && (llmStatus?.done ?? 0) > 0 ? [{
                  label: 'Re-apply LLM agreement…',
                  hint: 'Match the readings on file again under the agreement rules - no model is asked',
                  testId: 'llm-settle-again',
                  onSelect: () => setSettleOpen(true),
                }, {
                  label: 'Remove LLM readings…',
                  hint: 'From every model, or from one',
                  testId: 'remove-readings',
                  onSelect: () => setRemoveReadingsOpen(true),
                }] : []),
                ...(canWork && !isMap ? [{
                  label: 'Documents…',
                  hint: 'Whole-document transcriptions the pages are cut against',
                  testId: 'documents-open',
                  onSelect: () => setDocumentsOpen(true),
                }] : []),
                ...(canWork && !isMap ? [{
                  label: 'Settings…',
                  hint: 'What it runs, its models and conventions, what its data may be used for',
                  testId: 'settings-open',
                  onSelect: () => navigate(`/jobs/${jobId}/settings`),
                }] : []),
                ...(isAdmin && !active && purgeable?.files ? [{
                  label: `Purge ${plural(purgeable.pages, 'deleted page')}`,
                  hint: 'Delete their image files for good',
                  testId: 'purge-open',
                  danger: true,
                  onSelect: () => setPurgeOpen(true),
                }] : []),
              ]}
            />
          </div>
        </div>
        <div data-testid="job-state" className="mt-2.5 flex flex-wrap items-center gap-1.5 pointer-coarse:*:min-h-9 phone:mt-2">
          <PhaseStrip job={job} />
          {/* On a phone one row that scrolls along, rather than three. */}
          <div className="contents phone:flex phone:w-full phone:items-center phone:gap-1.5 phone:overflow-x-auto phone:no-scrollbar pointer-coarse:*:min-h-9">
          <ReviewProgress done={job.pages_checked ?? 0} total={(isMap ? job.tiles_total : job.pages_live) ?? 0}
                          unit={isMap ? 'tiles reviewed' : 'pages with every line checked'} />
          {job.accuracy && (
            <Badge data-testid="job-error-rate" tone="neutral"
                   data-cer={job.accuracy.cer.toFixed(4)} data-wer={job.accuracy.wer.toFixed(4)} data-lines={job.accuracy.lines}
                   title={`What the OCR got wrong, over every character of the ${plural(job.accuracy.lines, 'line')} it read and people `
                     + 'checked in this dataset. Lines language models checked among themselves do not count.'}
                   value={percent(job.accuracy.wer)}>
              CER <span className="font-mono text-[11px] tabular-nums text-ink">{percent(job.accuracy.cer)}</span> WER
            </Badge>
          )}
          <RightsChip jobId={jobId} status={job.rights_status ?? null} canEdit={canWork}
                      isOwner={job.owner === user} fromIiif={!!job.iiif_source}
                      onChanged={(status) => setJob((p) => (p ? { ...p, rights_status: status } : p))} />
          {!isMap && (
            <TestDataControls
              testPages={chipCounts['test-pages'] ?? 0}
              pages={job.pages_live ?? 0}
              newPagesTest={job.new_pages_test ?? false}
              canManage={canWork}
              onSwitch={(on) => {
                setJob((p) => (p ? { ...p, new_pages_test: on } : p))
                setNewPagesTest(jobId, on).catch((err: Error) => {
                  setJob((p) => (p ? { ...p, new_pages_test: !on } : p))
                  setError(err.message)
                })
              }}
              onMarkAll={(test) => markTest(null, test)}
            />
          )}
          <DataUseChips value={job.data_use} />
          {canCheck ? (
            <CompleteSwitch on={job.checked} onChange={(checked) => {
              setJob((p) => (p ? { ...p, checked } : p))
              setJobChecked(jobId, checked).catch((err: Error) => {
                setJob((p) => (p ? { ...p, checked: !checked } : p))
                setError(err.message)
              })
            }} />
          ) : job.checked && (
            <Badge data-testid="job-complete" tone="ok" icon={<CheckIcon />}
                   title="Marked complete: nothing more to do on it">
              Complete
            </Badge>
          )}
          </div>
        </div>
        {!!job.unreadable?.length && (
          <UnreadablePages pages={job.unreadable} onRetry={canWork && !active ? async () => {
            try {
              await retryIiifDownloads(jobId)
              refetch()
            } catch (err) {
              setError((err as Error).message)
            }
          } : undefined} />
        )}
        {canWork && notRun && !active && !uploading && (
          <StepsNotRunBanner notRun={notRun} onRun={() => { setRerunOnMissing(true); setRerunOpen(true) }} />
        )}
        {error && <p data-testid="job-error" role="alert" className="mt-2 text-sm text-danger">{error}</p>}
        {notice && (
          <p data-testid="job-notice" className="mt-2 text-sm text-ink-muted">
            {notice}
          </p>
        )}
        {!isMap && <DatasetViews jobId={jobId} active="pages" className="mt-2 phone:mt-1" />}
      </header>
      {rerunOpen && (
        <RerunDialog jobId={jobId} jobName={job.name} layoutOn={job.run_layout} notRun={notRun ?? undefined}
                     startOnMissing={rerunOnMissing} canDiscardChecked={canManage}
                     onClose={() => setRerunOpen(false)}
                     onDone={refetch} onError={setError} />
      )}
      {repredictOpen && (
        <RepredictDialog jobId={jobId} onClose={() => setRepredictOpen(false)}
                         onDone={refetch} onError={setError} />
      )}
      {addOpen && (
        <AddPagesDialog jobId={jobId} isMap={isMap} onClose={() => setAddOpen(false)} onAdded={refetch} onError={setError} />
      )}
      {redetectOpen && stale && (
        <RedetectDialog
          jobId={jobId}
          stale={stale}
          autoRedetect={job.auto_redetect}
          onAutoRedetect={(v) => setJob((j) => (j ? { ...j, auto_redetect: v } : j))}
          onClose={() => setRedetectOpen(false)}
          onDone={refetch}
          onError={setError}
        />
      )}
      {newerModels.length > 0 && job && (
        <NewerModelsDialog jobId={jobId} name={job.name} offers={newerModels}
                           onClose={() => setNewerModels([])} onStarted={refetch} onError={setError} />
      )}
      {checkOpen && <CheckDialog jobId={jobId} onClose={() => setCheckOpen(false)} />}
      {llmOpen && (
        <LlmReadDialog
          jobId={jobId}
          pageIds={llmPages}
          pageCount={job.pages_live ?? 0}
          selected={job.llm_model_ids ?? []}
          consensusMin={job.llm_consensus_min ?? 2}
          autocheck={job.llm_autocheck ?? false}
          consensusWithOcr={job.llm_consensus_with_ocr ?? false}
          prompt={job.llm_prompt ?? ''}
          promptSource={job.llm_prompt_source ?? 'dataset'}
          keptInHouse={!job.data_use.external_llm}
          withDocuments={documents.length > 0}
          onClose={() => setLlmOpen(false)}
          onStarted={(outcome) => {
            pollLlm()
            refetch()
            // Nothing queued means every page was already read: the progress strip has
            // nothing to show, so without this the click looks like it did nothing.
            if (outcome.queued === 0) {
              setNotice(outcome.reused > 0
                ? `Nothing new to read - ${outcome.reused} reading${outcome.reused === 1 ? '' : 's'} `
                  + 'already on file, now on this dataset\'s lines.'
                : 'Nothing to read - this dataset has no pages a model can be sent.')
            }
          }}
          onError={setError}
        />
      )}
      {documentsOpen && (
        <DocumentsDialog jobId={jobId} documents={documents} onClose={() => setDocumentsOpen(false)}
                         onChanged={() => loadDocuments(documents.some((d) => d.pages > 0))} />
      )}
      {purgeOpen && (
        <PurgeDialog jobId={jobId} onClose={() => setPurgeOpen(false)} onPurged={refetch} onError={setError} />
      )}
      {classesOpen && (
        <LayoutClassesDialog jobId={jobId} canEdit={canWork} onClose={() => setClassesOpen(false)} onChanged={refetch} />
      )}
      {rightsOf && (
        <PageRightsDialog jobId={jobId} pageIds={rightsOf} selection canEdit={canWork} onClose={() => setRightsOf(null)}
                          onSaved={() => setRightsOf(null)} />
      )}
      {assigning !== null && job && (
        <AssignPagesDialog job={job} pages={assigning} onClose={() => setAssigning(null)} onChanged={refetch}
                           onKeying={(keying) => setJob((p) => (p ? { ...p, ...keying } : p))} />
      )}
      {pageTypesOpen && (
        <PageTypesDialog jobId={jobId} canEdit={canWork} onClose={() => setPageTypesOpen(false)}
                         onChanged={() => { refetch(); loadPageTypes() }} />
      )}
      {removeReadingsOpen && (
        <RemoveReadingsDialog jobId={jobId} onClose={() => setRemoveReadingsOpen(false)}
                              onRemoved={() => { refetch(); pollLlm() }} onError={setError} />
      )}
      {settleOpen && (
        <SettleAgainDialog jobId={jobId} consensusMin={job.llm_consensus_min ?? 2}
                           autocheck={job.llm_autocheck ?? false}
                           consensusWithOcr={job.llm_consensus_with_ocr ?? false}
                           onClose={() => setSettleOpen(false)} onSettled={refetch} onError={setError} />
      )}
      {maskOpen && (
        <MaskExportDialog jobId={jobId} canFuse={!!job.run_tile} onClose={() => setMaskOpen(false)}
                          onError={setError} />
      )}
      {llmStatus && (llmStatus.active || llmStatus.error > 0) && !llmDismissed && (
        <LlmProgress
          status={llmStatus}
          onCancel={() => cancelLlmRead(jobId).then(pollLlm).catch((e: Error) => setError(e.message))}
          onRetry={() => retryLlmReads(jobId).then(pollLlm).catch((e: Error) => setError(e.message))}
          onDismiss={() => setLlmDismissed(true)}
        />
      )}
      {selected.size > 0 && !active && (
        <div className="mb-2 flex flex-wrap items-center gap-2 rounded-md border border-accent bg-accent-wash px-3 py-2 text-sm">
          <span className="font-medium text-accent-ink">{selected.size} selected</span>
          <button onClick={() => setSelected(new Set())} className={actionClass}>
            Clear
          </button>
          {canWork && !isMap && selectedLive > 0 && (
            <button
              data-testid="bulk-llm-read"
              className={actionClass}
              onClick={() => {
                setLlmPages(selectedPages.map((p) => p.id))
                setLlmOpen(true)
              }}
            >
              Transcribe with LLMs
            </button>
          )}
          {canWork && !isMap && selectedLive > 0 && (
            <>
              <button data-testid="bulk-run-lines" className={actionClass}
                      onClick={() => runOnSelection('lines')}
                      title="Detect the lines on these pages again">
                Detect lines
              </button>
              <button data-testid="bulk-run-ocr" className={actionClass}
                      onClick={() => runOnSelection('ocr')}
                      title="Read the text of these pages again, leaving checked lines alone">
                Re-read text
              </button>
            </>
          )}
          {canWork && !isMap && selectedLive > 0 && pageTypes.length > 0 && (
            <Select size="xs" data-testid="bulk-page-type" aria-label="Set the type of the selected pages" value=""
                    onChange={(e) => setTypeOf(selectedPages.map((p) => p.id), Number(e.target.value))}>
              <option value="" disabled>Set type…</option>
              {pageTypes.map((type) => <option key={type.id} value={type.id}>{type.name}</option>)}
            </Select>
          )}
          {canManage && !isMap && selectedLive > 0 && job?.double_keying && (
            // Two keyers to a page are chosen in the dialog, which opens on the selected pages.
            <button data-testid="bulk-assign-keyers" className={actionClass}
                    onClick={() => setAssigning(formatRanges(selectedPages.filter((p) => !isUncounted(p))
                      .map((p) => p.idx + 1)))}>
              Assign…
            </button>
          )}
          {canManage && !isMap && selectedLive > 0 && !job?.double_keying && assignable.length > 0 && (
            <Select size="xs" data-testid="bulk-assign" aria-label="Assign the selected pages to" value=""
                    onChange={(e) => assignTo(e.target.value === NOBODY_OPTION ? null : e.target.value)}>
              <option value="" disabled>Assign to…</option>
              {assignable.map((a) => <option key={a.username} value={a.username}>{a.display_name || a.username}</option>)}
              <option value={NOBODY_OPTION}>Nobody</option>
            </Select>
          )}
          {canWork && !isMap && selectedLive > 0 && (
            <button data-testid="bulk-test-pages" className={actionClass}
                    onClick={() => markTest(selectedPages.map((p) => p.id), !allTest)}>
              {allTest ? 'Unmark test pages' : 'Mark as test pages'}
            </button>
          )}
          {canWork && !isMap && selectedLive > 0 && (
            <button data-testid="bulk-rights" className={actionClass}
                    onClick={() => setRightsOf(selectedPages.filter((p) => !p.deleted).map((p) => p.id))}>
              Rights…
            </button>
          )}
          {canCheck && selectedLive > 0 && (
            <button onClick={bulkLayoutChecked} data-testid="bulk-layout-checked" className={actionClass}>
              {isMap
                ? (allChecked ? 'Mark unreviewed' : 'Mark reviewed')
                : (allChecked ? 'Mark layout incomplete' : 'Mark layout complete')}
            </button>
          )}
          {canManage && selectedDeleted > 0 && (
            <button onClick={() => bulkDelete(false)} className={actionClass}>
              Restore {selectedDeleted}
            </button>
          )}
          {canManage && selectedLive > 0 && (
            <button
              onClick={() => bulkDelete(true)}
              className="rounded border border-line-strong px-2 py-1 text-xs font-medium text-danger hover:border-danger"
            >
              Delete
            </button>
          )}
        </div>
      )}
      <div className="flex gap-4">
      <div className="min-w-0 flex-1">
      {(job.pages_live ?? 0) > 0 && (
        <div className="mb-2 flex items-start gap-1.5 max-md:flex-wrap">
          <span className="flex shrink-0 items-center gap-1.5 max-md:basis-full">
            <input id={PAGE_SEARCH} type="search" value={typed} maxLength={200} onChange={(e) => setSearch(e.target.value)}
                   onKeyDown={(e) => { if (e.key === 'Escape') setSearch('', 0) }}
                   placeholder="Search page names" aria-label="Search page names"
                   className="h-6 w-44 rounded border border-line bg-ground px-2 text-xs focus:border-accent focus:outline-none max-md:flex-1 pointer-coarse:h-9" />
            {search && (
              <span data-testid="page-search-count" aria-live="polite" className="whitespace-nowrap text-xs text-ink-subtle">
                {plural(matched, 'page')} found
              </span>
            )}
          </span>
          <div data-testid="page-filters"
               className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5 phone:flex-nowrap phone:overflow-x-auto phone:no-scrollbar">
          {[...filters, ...(runFilter ? [runFilter] : [])].map((f) => {
            const count = f === runFilter ? matched : chipCounts[f.key] ?? 0
            const active = filter.key === f.key
            if (count === 0 && !active
              && (HIDDEN_WHEN_EMPTY.has(f.key) || f.key.startsWith('type:') || f.key.startsWith('assigned:'))) return null
            if (f.key === 'unassigned' && !assignmentsInUse && !active) return null
            return (
              <button
                key={f.key}
                data-testid={`page-filter-${f.key}`}
                onClick={() => setFilter(f.key)}
                className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border py-0.5 text-xs ${
                  f.person ? 'pl-0.5 pr-2.5' : 'px-2.5'} ${
                  active
                    ? 'border-accent bg-accent-wash font-medium text-accent-ink'
                    : 'border-line text-ink-muted hover:border-line-strong'
                }`}
              >
                {f.person && <Avatar name={f.person} size="xs" className="h-4 w-4 text-[8px]" />}
                {f.label} · {count}
              </button>
            )
          })}
          </div>
          <div className="relative shrink-0 phone:hidden">
            <button
              data-testid="page-columns"
              {...menuTrigger(columnsOpen)}
              onClick={(e) => {
                e.stopPropagation()
                setColumnsOpen((v) => !v)
              }}
              className="rounded-full border border-line px-2.5 py-0.5 text-xs text-ink-subtle hover:text-ink"
            >
              Columns
            </button>
            {columnsOpen && (
              <div
                onClick={(e) => e.stopPropagation()}
                className={`absolute right-0 top-full z-20 mt-1 w-48 ${popoverChrome} p-1`}
              >
                {available.map((col) => (
                  <label
                    key={col.key}
                    className="flex cursor-pointer items-center gap-2 rounded px-2 py-1 text-xs text-ink-muted hover:bg-accent-wash hover:text-ink"
                  >
                    <input
                      type="checkbox"
                      id={`page-col-${col.key}`}
                      checked={!hiddenColumns.includes(col.key)}
                      onChange={() => {
                        const next = hiddenColumns.includes(col.key)
                          ? hiddenColumns.filter((k) => k !== col.key)
                          : [...hiddenColumns, col.key]
                        setHiddenColumns(next)
                        saveHiddenColumns(next)
                      }}
                      className="accent-accent"
                    />
                    {col.label}
                  </label>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
      {pages.length === 0 ? (
        <p data-testid="no-pages" className="text-sm text-ink-subtle">
          {!search ? 'No pages yet.' : rowsLoading ? 'Searching…' : (
            <>
              No page {filter.key === 'all' ? '' : `under ${filter.label} `}has “{search}” in its name.{' '}
              <Button variant="ghost" size="xs" onClick={() => setSearch('', 0)}>Clear search</Button>
            </>
          )}
        </p>
      ) : (
        // A phone scrolls the table inside its card, keeping the selection, the scan and the
        // page number pinned at its left edge so a row stays recognisable.
        <div data-testid="pages-table-card" className={`relative overflow-x-auto ${cardChrome}`}>
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-line text-left text-xs text-ink-subtle">
                <th className={`select-none px-3 py-2 font-medium pointer-coarse:px-0 ${PIN.check}`}>
                  <label className="flex items-center">
                    {(() => {
                      const { allSelected, indeterminate } = visibleSelectionState(pages, selected)
                      return (
                        <input
                          type="checkbox"
                          aria-label="Select every page shown"
                          checked={allSelected}
                          ref={(el) => {
                            if (el) el.indeterminate = indeterminate
                          }}
                          onChange={(e) =>
                            setSelected(e.target.checked ? new Set(pages.map((p) => p.id)) : new Set())
                          }
                          className="cursor-pointer accent-accent"
                        />
                      )
                    })()}
                  </label>
                </th>
                <th className={`px-3 py-2 font-medium ${PIN.image}`}>Image</th>
                {columns.map((col) => (
                  <th
                    key={col.key}
                    onClick={() => toggleSort(col.key)}
                    title={col.title}
                    aria-sort={sort.key === col.key ? (sort.dir === 1 ? 'ascending' : 'descending') : 'none'}
                    className={`cursor-pointer select-none whitespace-nowrap px-3 py-2 font-medium ${
                      sort.key === col.key ? 'text-accent-ink' : ''
                    } ${col.key === 'idx' ? PIN.number : ''} ${narrowHidden(col.key, !!job.accuracy)}`}
                  >
                    {col.label} {sort.key === col.key ? (sort.dir === 1 ? '↑' : '↓') : ''}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {pages.map((page) => (
                <tr
                  key={page.id}
                  data-page-row={page.id}
                  onClick={() => navigate(pageHref(page))}
                  onMouseEnter={() => previewPage(page)}
                  style={{ contentVisibility: 'auto', containIntrinsicSize: 'auto 65px' }}
                  className={`cursor-pointer border-b border-line/60 last:border-b-0 hover:bg-raised ${
                    page.deleted ? 'opacity-50' : ''
                  } ${page.id === hoverId ? 'bg-accent-wash' : ''}`}
                >
                  <td className={`select-none px-3 py-1 pointer-coarse:px-0 ${PIN.check}`}>
                    {/* The label takes a tap beside the box on a touch screen, and keeps it
                        from reaching the row, which would open the page. */}
                    <label onClick={(e) => e.stopPropagation()} className="flex items-center">
                      <Check
                        aria-label={`Select ${page.filename}`}
                        checked={selected.has(page.id)}
                        onChange={() => undefined}
                        onClick={(e) => {
                          e.stopPropagation()
                          if (e.shiftKey) window.getSelection()?.removeAllRanges()
                          toggleRow(page, e.shiftKey)
                        }}
                        className="cursor-pointer"
                      />
                    </label>
                  </td>
                  <td className={`px-3 py-1 ${PIN.image}`}>
                    {/* A duplicate or an unreadable scan is never ingested, so it has no rendition. */}
                    {page.deleted || isUncounted(page) ? (
                      <div className="h-14 w-10 rounded-sm bg-raised" />
                    ) : page.status === 'pending' ? (
                      <div className="h-14 w-10 animate-pulse rounded-sm bg-raised" />
                    ) : (
                      <img
                        key={`${page.id}-${page.status}`}
                        src={renditionUrl(page.id, 'thumb', page.rotation)}
                        alt={page.filename}
                        width={thumbWidth(page)}
                        height={56}
                        loading="lazy"
                        className="h-14 w-auto rounded-sm bg-raised object-contain max-md:max-w-10"
                      />
                    )}
                  </td>
                  {columns.map((col) => (
                    <td
                      key={col.key}
                      data-col={col.key}
                      className={col.key === 'filename' ? 'max-w-0 truncate px-3 py-1 max-md:min-w-36'
                        : `whitespace-nowrap px-3 py-1 ${col.key === 'idx' ? PIN.number : ''} ${narrowHidden(col.key, !!job.accuracy)}`}
                    >
                      {renderCell(col.key, page)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {matched > pages.length && (
        <div className="mt-2 flex items-center justify-center gap-3 text-xs text-ink-subtle">
          <span data-testid="page-count">Showing {pages.length} of {matched}</span>
          <Button size="xs" data-testid="page-more" disabled={rowsLoading} onClick={showMore}>
            Show more
          </Button>
        </div>
      )}
      {upload && <div className="mt-3"><UploadProgress progress={upload} /></div>}
      {canAppend && !upload && (
        <button
          data-testid="add-pages"
          onClick={() => fileInput.current?.click()}
          className="mt-3 w-full rounded-md border-2 border-dashed border-line-strong px-3 py-3 text-sm text-ink-muted hover:border-accent hover:text-accent-ink disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:border-line-strong disabled:hover:text-ink-muted"
        >
          + Add pages - drop scans anywhere or click to browse
          {isAdmin && (
            <span
              onClick={(e) => {
                e.stopPropagation()
                setAddOpen(true)
              }}
              className="ml-2 text-xs underline underline-offset-2 hover:text-accent-ink"
            >
              from server path
            </span>
          )}
        </button>
      )}
      {canWork && !active && !upload && !isMap && (
        <label className="mt-1 flex cursor-pointer items-center justify-center gap-1.5 text-xs text-ink-muted">
          <input type="checkbox" data-testid="add-as-test" checked={addAsTest ?? job.new_pages_test ?? false}
                 onChange={(e) => setAddAsTest(e.target.checked)} className="cursor-pointer accent-accent" />
          Add as test pages
        </label>
      )}
      <input
        ref={fileInput}
        type="file"
        multiple
        accept={isMap ? 'image/*' : 'image/*,application/pdf,.pdf,.txt,text/plain'}
        className="hidden"
        onChange={(e) => {
          if (e.target.files?.length) addFiles(e.target.files)
          e.target.value = ''
        }}
      />
      </div>
      <aside className="hidden w-[30rem] shrink-0 xl:block">
        <div className={`sticky top-6 overflow-hidden ${cardChrome} shadow-sm`}>
          {hoverId !== null ? (
            <div
              className="relative w-full"
              style={{ aspectRatio: hoverPage?.width && hoverPage?.height ? `${hoverPage.width} / ${hoverPage.height}` : '2 / 3' }}
            >
              <img src={renditionUrl(hoverId, 'screen', hoverPage?.rotation)} alt=""
                   className="block h-full w-full object-fill" />
              <CopyImageButton url={renditionUrl(hoverId, 'screen', hoverPage?.rotation)} onError={setError}
                               className="absolute right-1.5 top-1.5 z-10" />
              {preview && !isMap && (
                <svg viewBox="0 0 1 1" preserveAspectRatio="none" className="absolute inset-0 h-full w-full">
                  {preview.elements
                    .filter((e) => e.kind !== 'orphan')
                    .map((e) => (
                      <rect
                        key={e.id}
                        x={e.bbox[0]}
                        y={e.bbox[1]}
                        width={e.bbox[2] - e.bbox[0]}
                        height={e.bbox[3] - e.bbox[1]}
                        fill="transparent"
                        stroke={classColor(e.class_name)}
                        strokeWidth={1.25}
                        strokeDasharray={e.kind === 'container' ? '4 3' : undefined}
                        vectorEffect="non-scaling-stroke"
                      />
                    ))}
                </svg>
              )}
              {preview && isMap && (
                <svg viewBox="0 0 1 1" preserveAspectRatio="none" className="absolute inset-0 h-full w-full">
                  {(preview.regions ?? []).map((r) => {
                    // A traced line is an open path with nothing to fill.
                    const line = r.kind === 'polyline'
                    const color = regionColor(r)
                    const pts = (ring: typeof r.points) => ring.map((p) => `${p[0]},${p[1]}`).join('L')
                    return (
                      <path
                        key={r.id}
                        d={line
                          ? 'M' + pts(r.points)
                          : [r.points, ...r.holes].map((ring) => 'M' + pts(ring) + 'Z').join(' ')}
                        fillRule="evenodd"
                        fill={line ? 'none' : color}
                        fillOpacity={line ? undefined : 0.3}
                        stroke={color}
                        strokeWidth={line ? 2 : 1.25}
                        strokeLinejoin="round"
                        vectorEffect="non-scaling-stroke"
                      />
                    )
                  })}
                </svg>
              )}
            </div>
          ) : (
            <div className="flex h-72 items-center justify-center px-4 text-center text-sm text-ink-subtle">
              Nothing to preview yet
            </div>
          )}
        </div>
      </aside>
      </div>
    </div>
  )
}


/** The steps switched on that have not run on some pages, by name and count. */
function StepsNotRunBanner({ notRun, onRun }: { notRun: StepsNotRun; onRun: () => void }) {
  const missed = MISSED_STEPS.filter((step) => notRun[step] > 0)
  if (missed.length === 0) return null
  const [first, ...rest] = missed
  const name = STEP_NAME[first]
  return (
    <div data-testid="steps-not-run" role="status"
         className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-md border border-accent/30 bg-accent-wash px-3 py-2 text-sm">
      <span className="min-w-0 flex-1">
        <span className="font-medium">{name[0].toUpperCase() + name.slice(1)} has not run on {plural(notRun[first], 'page')}</span>
        {rest.map((step) => `, ${STEP_NAME[step]} on ${notRun[step]}`).join('')}
        <span className="text-ink-muted"> - {missed.length === 1 ? 'it was' : 'they were'} off when those pages went through.</span>
      </span>
      <Button size="xs" data-testid="steps-not-run-open" onClick={onRun}>Run on those pages…</Button>
    </div>
  )
}

function UnreadablePages({ pages, onRetry }: { pages: UnreadablePage[]; onRetry?: () => void }) {
  const files = pages.filter((page) => !page.iiif)
  const downloads = pages.filter((page) => page.iiif)
  const one = (list: UnreadablePage[]) => list.length === 1
  return (
    <div data-testid="unreadable-pages" className="mt-2 text-sm text-danger">
      {files.length > 0 && (<>
        <p>
          {one(files) ? 'One file' : `${files.length} files`} could not be read as an image and{' '}
          {one(files) ? 'was' : 'were'} left out - delete {one(files) ? 'it' : 'them'} and upload a readable copy.
        </p>
        <ul className="ml-4 list-disc">
          {files.map((page) => <li key={page.id}>{page.error}</li>)}
        </ul>
      </>)}
      {downloads.length > 0 && (<>
        <p data-testid="iiif-failed">
          {one(downloads) ? 'One page' : `${downloads.length} pages`} could not be downloaded from the image server
          and {one(downloads) ? 'is' : 'are'} left out for now.
          {onRetry && (
            <button type="button" data-testid="iiif-retry" onClick={onRetry} className="ml-2 font-medium underline">
              Retry
            </button>
          )}
        </p>
        <ul className="ml-4 list-disc">
          {downloads.map((page) => <li key={page.id}>{page.error}</li>)}
        </ul>
      </>)}
    </div>
  )
}

/** Where a IIIF dataset came from, as the archive asks to be credited: a part of the
 *  dataset's line of facts. */
function IiifSourceFacts({ source }: { source: IiifSource }) {
  const rightsLink = /^https?:\/\//.test(source.rights)
  return (
    <span data-testid="iiif-source-line" className="inline-flex flex-wrap items-center gap-x-1.5">
      <span>from a <a data-testid="iiif-source-manifest" href={source.manifest} target="_blank" rel="noreferrer"
                      className="text-accent-ink hover:underline">IIIF manifest ↗</a></span>
      {source.attribution && <><MetaDot /><span data-testid="iiif-source-attribution">{source.attribution}</span></>}
      {source.rights && (<>
        <MetaDot />
        {rightsLink
          ? <a href={source.rights} target="_blank" rel="noreferrer" className="text-accent-ink hover:underline">{source.rights}</a>
          : <span>{source.rights}</span>}
      </>)}
    </span>
  )
}

function MetaDot() {
  return <span aria-hidden="true" className="text-line-strong">·</span>
}


/** How much of the dataset is test data, and for its owner the switch and the dataset-wide
 *  marking. Test pages are never trained on, nor any page with the same scan. */
/** How much of the dataset a person has checked, as a chip with a bar; the title says in
 *  what unit. */
function ReviewProgress({ done, total, unit }: { done: number; total: number; unit: string }) {
  const finished = total > 0 && done >= total
  return (
    <Badge data-testid="job-review-count" title={`${done} of ${total} ${unit}`} tone={finished ? 'ok' : 'neutral'}
           icon={finished ? <CheckIcon /> : <ProgressRing share={total ? done / total : 0} />} value={`${done}/${total}`}>
      {unit.startsWith('tiles') ? 'Tiles reviewed' : 'Pages checked'}
    </Badge>
  )
}

/** A share as a ring filling clockwise, small enough to sit at a chip's front. */
function ProgressRing({ share }: { share: number }) {
  const r = 4.5
  const around = 2 * Math.PI * r
  return (
    <svg viewBox="0 0 12 12" className="size-3 -rotate-90 text-ok">
      <circle cx="6" cy="6" r={r} fill="none" stroke="var(--color-line-strong)" strokeWidth="1.5" />
      <circle cx="6" cy="6" r={r} fill="none" stroke="currentColor" strokeWidth="1.5"
              strokeDasharray={`${share * around} ${around}`} />
    </svg>
  )
}

/** The dataset marked as needing no more work, which the dataset list shows and filters by. */
function CompleteSwitch({ on, onChange }: { on: boolean; onChange: (on: boolean) => void }) {
  return (
    <ChipButton role="switch" aria-checked={on} data-testid="job-complete" tone={on ? 'ok' : 'neutral'}
                icon={on ? <CheckIcon /> : undefined}
                title="Mark the dataset complete: nothing more to do on it" onClick={() => onChange(!on)}>
      Complete
      <SwitchKnob on={on} onColor="bg-ok" />
    </ChipButton>
  )
}

function TestDataControls({ testPages, pages, newPagesTest, canManage, onSwitch, onMarkAll }: {
  testPages: number
  pages: number
  newPagesTest: boolean
  canManage: boolean
  onSwitch: (on: boolean) => void
  onMarkAll: (test: boolean) => void
}) {
  const [open, setOpen] = useState(false)
  const state = testPages === 0 ? 'none' : testPages === pages && newPagesTest ? 'whole' : 'some'
  const label = state === 'none' ? 'No test pages' : state === 'whole' ? 'Test set' : 'Test pages'
  const value = state === 'some' ? `${testPages}/${pages}` : undefined
  if (!canManage) {
    return state !== 'none' && <TestDataChip data-testid="job-test-pages" value={value}>{label}</TestDataChip>
  }
  return (
    <>
      <ChipButton data-testid="job-test-pages" onClick={() => setOpen(true)} title={TEST_PAGE_MEANING}
                  tone={state === 'none' ? 'neutral' : 'test'} icon={<FlaskIcon />} value={value} caret>
        {label}
      </ChipButton>
      {open && (
        <TestDataDialog
          state={state}
          testPages={testPages}
          onClose={() => setOpen(false)}
          onSave={(next) => {
            setOpen(false)
            if (next === 'whole') onMarkAll(true)
            else if (next === 'none') onMarkAll(false)
            else if (newPagesTest) onSwitch(false)
          }}
        />
      )}
    </>
  )
}

type TestDataState = 'none' | 'some' | 'whole'

function TestDataDialog({ state, testPages, onClose, onSave }: {
  state: TestDataState
  testPages: number
  onClose: () => void
  onSave: (next: TestDataState) => void
}) {
  // Follows the dataset until something is picked: the counts behind `state` can arrive
  // after the dialog opened.
  const [picked, setChoice] = useState<TestDataState | null>(null)
  const choice = picked ?? state
  const choices: [TestDataState, string][] = [
    ['none', 'No test pages'],
    ...(state === 'some' ? [['some', `Keep the ${testPages} test page${testPages === 1 ? '' : 's'} marked now`] as [TestDataState, string]] : []),
    ['whole', 'The whole dataset, including pages added later'],
  ]
  return (
    <Modal title="Test data" onClose={onClose}>
      <p className="mb-3 text-sm text-ink-muted">
        Test pages are kept out of every training run, so a model can be scored on pages it
        never saw. Pages with the same scan as a test page are kept out of training too.
      </p>
      <fieldset className="mb-3 space-y-1.5" data-testid="test-data-choice">
        {choices.map(([value, label]) => (
          <label key={value} className="flex cursor-pointer items-center gap-2 text-sm text-ink">
            <input type="radio" name="test-data" value={value} checked={choice === value}
                   onChange={() => setChoice(value)} className="accent-accent" />
            {label}
          </label>
        ))}
      </fieldset>
      {choice === 'none' && testPages > 0 && (
        <p className="mb-3 text-sm text-warn" data-testid="test-data-unmark-warning">
          Training may then use the {testPages} page{testPages === 1 ? '' : 's'} marked now.
        </p>
      )}
      <p className="mb-4 text-xs text-ink-muted">
        Single pages: click a row's Test cell, select rows and choose Mark as test pages, or
        switch Test page in the page viewer.
      </p>
      <div className="flex justify-end gap-2">
        <button onClick={onClose} className={modalBtn}>Cancel</button>
        <button onClick={() => onSave(choice)} disabled={choice === state} className={`${modalPrimaryBtn} disabled:opacity-40`}>
          Save
        </button>
      </div>
    </Modal>
  )
}
