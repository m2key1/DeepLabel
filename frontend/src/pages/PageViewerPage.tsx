import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import {
  deleteLine,
  patchLineOrientation,
  turnPage,
  patchLinePolygon,
  reocrLine,
  getJob,
  getJobLayoutClasses,
  conflictOf,
  getPage,
  getJobCharacters,
  cancelLlmRead, getLlmReadStatus, removeCandidate,
  getPageCandidates,
  attachCandidate,
  runPagePhase,
  getReviewQueue,
  patchLine,
  listModels,
  renditionUrl,
  setElementChecked,
  setLineChecked,
  setLineKeyerDone,
  READING_ORDERS,
  READING_ORDER_LABEL,
  markTestPages,
  setPageNote,
  setPageReadingOrder,
  tilesUrl,
  isUncounted,
} from '../api'
import type {
  Bbox, EditSpan, JobDetail, Line, LineCandidate, LineFill, LlmReadStatus, PageDetail, PageElement,
  PagePhase, RegistryModel, ReviewQueue, RevertResult, TextSave,
} from '../api'
import { NoteTag } from '../components/NoteTag'
import { TestDataChip, TestPageSwitch } from '../components/TestPage'
import { useSetCrumbs } from '../components/NavBar'
import { PresenceAvatars } from '../components/presence/PresenceAvatars'
import { PageReference } from '../components/corpus/PageReference'
import { PresenceBanner } from '../components/presence/PresenceBanner'
import { LineConflict, type Conflict } from '../components/viewer/LineConflict'
import { usePresence, usePresenceLocation } from '../presence'
import type { Crumb } from '../components/NavBar'
import { BarDivider, Button, ButtonGroup, GroupButton, Toggle } from '../components/ui/Button'
import { Select } from '../components/ui/Field'
import { Segmented } from '../components/ui/Segmented'
import {
  BoxZoomIcon, CutIcon, EraserIcon, FingerIcon, FreeIcon, KeyboardIcon, MergeIcon, MultiIcon, PanelIcon, PenIcon, PolygonIcon,
  RemoveCornerIcon, RereadIcon, RevertIcon, RotateIcon, SnapAngleIcon, TrashIcon, TurnedBoxIcon,
  UprightBoxIcon,
  ChevronIcon,
} from '../components/icons'
import { boxChrome } from '../components/chrome'
import { Splitter } from '../components/ui/Splitter'
import { LineLoupe } from '../components/viewer/LineLoupe'
import { stepPage } from '../components/viewer/pageSteps'
import { PageReview } from '../components/viewer/PageReview'
import { LineCandidates, offeredReadings } from '../components/viewer/LineCandidates'
import { LineReadings } from '../components/viewer/LineReadings'
import { UnmatchedReadings } from '../components/viewer/UnmatchedReadings'
import { isMachineAuthor, readerName } from '../components/viewer/readers'
import type { Reading } from '../components/viewer/LineReadings'
import { RemoveReadingsDialog } from '../components/job/RemoveReadingsDialog'
import { RunMenu } from '../components/viewer/RunMenu'
import { LlmReadDialog } from '../components/job/LlmReadDialog'
import { CopyImageButton } from '../components/CopyImageButton'
import { PhoneTyping, useVisibleFoot } from '../components/viewer/PhoneTyping'
import { ScanSheet, WholePage } from '../components/viewer/ScanSheet'
import { useHasTouch, useIsCoarse, useIsPhone } from '../hooks/useMediaQuery'
import { OrderOverlay } from '../components/viewer/OrderOverlay'
import { EditorShell } from '../editor/EditorShell'
import { ObjectList } from '../editor/ObjectList'
import type { ObjectGrouping } from '../editor/ObjectList'
import { PenPanel } from '../editor/PenPanel'
import { ToolPalette } from '../editor/ToolPalette'
import { BrushPanel, brushOnGlass, clampBrush, stepBrush } from '../editor/BrushPanel'
import type { Tool } from '../editor/types'
import { ShortcutSheet } from '../editor/ShortcutSheet'
import { StatusBar } from '../editor/StatusBar'
import { ModelProvenance } from '../components/viewer/ModelProvenance'
import { PageInfo } from '../components/viewer/PageInfo'
import { PageRightsChip } from '../components/job/RightsDialog'
import type { Notice } from '../editor/StatusBar'
import { useZoomReadout } from '../editor/useZoomReadout'
import { TOUCH_GRID, TouchButton } from '../editor/TouchButton'
import { FINGER_SLOP_PX, coalescedPointers, isDrawPointer, isPenEraser, mergeModifiers } from '../editor/pointerInput'
import { useImageSurface } from '../hooks/useImageSurface'
import { fingerWords, useFingerDraws } from '../hooks/useFingerDraws'
import { usePointerDrag } from '../hooks/usePointerDrag'
import { useFocusKey } from '../hooks/useFocusKey'
import { FocusNote } from '../editor/FocusNote'
import { inNextFrame } from '../hooks/nextFrame'
import { usePolling } from '../hooks/usePolling'
import { spanOf, useEditHistory } from '../editor/useEditHistory'
import { EditQueue, isTemporary, temporaryId } from '../editor/editQueue'
import type { Edit, QueueHooks } from '../editor/editQueue'
import {
  deleteRows, drawBox, drawLine, localSteps, mergeBoxes, mergeLinesEdit, moveLine, patchBox, reshapeSetEdit,
  setPageFlag, splitBox, splitLineEdit,
} from '../editor/pageEdits'
import { keyedQueue, RevisionBook, useGuardedSave } from '../editor/guardedSave'
import { applyLineEraseOverlay } from '../editor/gestureOverlay'
import type { LineEraseOverlay } from '../editor/gestureOverlay'
import { usePageLiveFeed } from '../editor/usePageLiveFeed'
import { simplifyPolyline } from '../lib/geometry/core'
import { eraseFromGeom } from '../lib/geometry/region'
import {
  REVIEW_THRESHOLDS, classColor, classInk, confBadgeClass, getElementPenShapes, getHiddenClasses, setClassColors, getLinePenShape,
  getOcrFrac, setElementPenShapes,
  getPenClass, clampKeyboardSize, clampLoupeHeight, getKeyboardPlace, getKeyboardSize, getLoupeHeight,
  getReadingsFrac, getReadingsOpen, isBusy, setReadingsOpen, getGroupHiddenClasses, setGroupHiddenClasses,
  setHiddenClasses, setLoupeHeight,
  setKeyboardPlace, setKeyboardSize, setLinePenShape, setOcrFrac, setPenClass, setReadingsFrac, setReviewConf,
} from '../util'
import type { LinePenShape } from '../util'
import { clamp01, polyCenter, polyMinX, polyMinY } from '../lib/geometry/core'
import type { Ring } from '../lib/geometry/core'
import { allowedShapes, elementShape, reshaped, withinLevel, wrapped } from '../lib/geometry/elementShape'
import type { ElementShape } from '../lib/geometry/elementShape'
import {
  acrossQuad, angleAround, angledQuad, bigEnough, boxRing, containingStack, cropAxis, cropPlan, dropVertex, lineBox, linesAt, minAreaQuad, moveBbox, moveEdge, moveEdgeFree, movePoly, orderBbox, polyBigEnough, polygonCrossing, quadAngle, quadCrossing, resizeBbox, resizeQuadCorner, rotateHandleAnchor, rotatePoly, splitLongSides, splitSide, turnedAbout,
} from '../lib/geometry/quad'
import { DIMMED_OPACITY, NEAR_PX, boundsNear, ringTouchesBox } from '../lib/geometry/near'
import { fitRings, frameOf, moveRings, scaledFrame, turnRings } from '../lib/geometry/group'
import { PAGE_VIEW, boxAttrs, inUnits, ringPoints, segmentAttrs } from '../lib/geometry/overlay'
import { confStroke, elMinConf, profileStops } from '../lib/confidence'
import { RegionLabel } from '../components/viewer/RegionLabel'
import { errorRates, percent, wasRead } from '../lib/errorRate'
import { DECORATIVE, LINE_CLASS, isEditable } from '../lib/layoutClasses'
import { composedEdit, displayed, sameText } from '../lib/text'
import { useAuth } from '../auth'
import { reaches } from '../lib/roles'
import { useCommand } from '../commands'
import { comboLabel, eventCombo, useSettings } from '../settings'
import { beyondPlain, orderByGroups } from '../palette'
import { useAutoClear } from '../messages'

// The most a presence heartbeat carries (routes/presence.py MAX_TARGETS).
const PRESENCE_TARGETS_MAX = 500

// What a gathered shape is filled with, wherever it is drawn.
const GATHERED_TINT = 'color-mix(in srgb, var(--ui-warn) 20%, transparent)'
// A coarse pointer gets a wider reach than the handle shows.
const SQUARE_HANDLE = `absolute -ml-[5px] -mt-[5px] h-[10px] w-[10px] rounded-sm border border-white bg-accent shadow pointer-coarse:after:absolute pointer-coarse:after:-inset-2 pointer-coarse:after:content-['']`
const ROUND_HANDLE = `absolute -ml-[6px] -mt-[6px] h-[12px] w-[12px] rounded-full border-2 border-accent bg-white shadow pointer-coarse:after:absolute pointer-coarse:after:-inset-2 pointer-coarse:after:content-['']`

const HANDLES: [string, number, number][] = [
  ['nw', 0, 0], ['n', 0.5, 0], ['ne', 1, 0], ['e', 1, 0.5],
  ['se', 1, 1], ['s', 0.5, 1], ['sw', 0, 1], ['w', 0, 0.5],
]

type Pt = [number, number]

// What an outline being reshaped belongs to: a text line, or a layout element in a
// dataset that draws its elements as outlines.
type Outlined = 'line' | 'element'

type Drag =
  | { mode: 'move'; id: number; from: Pt; origin: Bbox; bbox: Bbox }
  | { mode: 'resize'; id: number; corner: string; bbox: Bbox }
  | { mode: 'new'; from: Pt; bbox: Bbox }
  | { mode: 'lvertex'; of: Outlined; id: number; vi: number; origin: Ring; poly: Ring }
  | { mode: 'ledge'; of: Outlined; id: number; ei: number; from: Pt; origin: Ring; poly: Ring }
  | { mode: 'lmove'; of: Outlined; id: number; from: Pt; origin: Ring; poly: Ring }
  | { mode: 'lrotate'; of: Outlined; id: number; origin: Ring; center: Pt; from: number; poly: Ring }
  | { mode: 'lside'; from: Pt; to: Pt }
  | { mode: 'cut'; from: Pt; to: Pt }
  // Shift-drag over the page. A press that never moved is a shift-click on whatever is
  // under it, so both gestures start the same way and part at the end.
  // adds: begun with Shift or Multi, so it never lets go of what is already picked.
  | { mode: 'lasso'; from: Pt; to: Pt; adds: boolean }
  // A gathered set worked on as one, by its frame: moved, scaled by a handle, or turned.
  | { mode: 'gmove'; from: Pt; origin: GroupShape[]; shapes: GroupShape[] }
  | { mode: 'gscale'; handle: string; frame: Bbox; origin: GroupShape[]; shapes: GroupShape[] }
  | { mode: 'gturn'; center: Pt; from: number; turn: number; origin: GroupShape[]; shapes: GroupShape[] }

// One shape of a gathered set. An upright box stays one through a move or a scale, and is
// saved as a box; a turn makes it an outline.
interface GroupShape { kind: 'element' | 'line'; id: number; ring: Ring; upright: boolean }

const ringsOf = (shapes: GroupShape[]) => shapes.map((s) => s.ring)
const reshapedGroup = (origin: GroupShape[], rings: Ring[], turned = false): GroupShape[] =>
  origin.map((s, i) => ({ ...s, ring: rings[i], upright: s.upright && !turned }))

// A line being drawn with the Line pen: one side first (two clicks, or one drag), then
// a click for the height. It outlives a single drag, so it is not part of `Drag`.
interface LineDraft {
  a: Pt
  b: Pt | null
}

// Modifier keys are read live during a drag: Ctrl (or Cmd) switches a corner or edge drag
// between rigid and free, Shift snaps a turn. They are re-read on every pointer move and
// on the key itself, so pressing Ctrl halfway through a drag takes effect at once.
interface Modifiers {
  shift: boolean
  ctrl: boolean
}
const MODIFIER_KEYS = new Set(['Control', 'Meta', 'Shift'])

// A press that travels less than this (screen px) before release is a click.
const CLICK_SLOP_PX = 6
// A tap on a side gives a rotated box no height, only the tremor of the hand; a line of text on
// a page shown whole is not much more than this.
const LEAST_HEIGHT_PX = 3

const gathered = (count: number, kind: 'element' | 'line') =>
  `${count} ${kind === 'line' ? (count === 1 ? 'line' : 'lines') : (count === 1 ? 'box' : 'boxes')}`

// How near the first corner counts as clicking it. Wider than the click slop above: this
// is aiming at a 10px marker, not telling a click from a drag.
const CLOSE_SLOP_PX = 12
// A freehand stroke records a point every so many screen px, and on release keeps only
// the ones that bend the line by more than the tolerance - so a slow straight sweep ends
// up as its two ends. The tile editor draws by the same numbers.
const FREEHAND_STEP_PX = 3
const FREEHAND_TOLERANCE_PX = 2
const BRUSH_KEY = 'deeplabel.viewer.brushRadius'
const FILL_KEY = 'deeplabel.viewer.fill'
// Two tints taken in turn, so lines that touch still read as two. Neither is the accent or
// the warning colour, which mean hovered and gathered.
const lineTint = (colour: string, percent: number) => `color-mix(in srgb, ${colour} ${percent}%, transparent)`
const LINE_FILLS: Record<LineFill, string[]> = {
  alternating: [lineTint('var(--ui-series-1)', 25), lineTint('var(--ui-series-5)', 25)],
  // Stronger than the pair, so the darker overlap of two lines stands out.
  single: [lineTint('var(--ui-series-1)', 35)],
}
// What the brush has reached during one sweep, so the whole sweep persists at once and
// undoes in one step.
interface EraseStroke {
  touched: Set<number>
  after: Map<number, Ring>
  deletedIds: Set<number>
  spared: Set<number> // checked or corrected lines the brush passed over and left alone
  lines: Map<number, Line>
  last: Pt
}

const TURN_STEP_DEG = 1
const TURN_SNAP_DEG = 5
// How far outside the top side the rotate handle sits, in screen px.
const ROTATE_HANDLE_PX = 24

type Stage = 'enter' | 'page' | 'element'
type SortMode = 'reading' | 'confidence'

// The share of the strip each splitter may give its pane.
const OCR_FRAC = { least: 0, most: 0.7 }
const READINGS_FRAC = { least: 0.1, most: 0.8 }
const clampOcrFrac = (f: number) => Math.min(OCR_FRAC.most, Math.max(OCR_FRAC.least, f))
const clampReadingsFrac = (f: number) => Math.min(READINGS_FRAC.most, Math.max(READINGS_FRAC.least, f))

// How close to the bottom edge a dragged keyboard's lower edge must come to dock again.
const KEYBOARD_SNAP_PX = 48

// A layout pen's three shapes, as the class rail offers them and the Element shape switch
// turns a selected element into.
const ELEMENT_PENS: Record<ElementShape, { label: string; hint: string; editHint: string; article: string; icon: ReactNode }> = {
  box: {
    label: 'Draw as an upright box', article: 'an upright box', icon: <UprightBoxIcon />,
    hint: 'Box: drag, or click two corners',
    editHint: 'Upright box: the box around it, square to the page',
  },
  rotated: {
    label: 'Draw as a rotated box', article: 'a rotated box', icon: <TurnedBoxIcon />,
    hint: 'Rotated box: three clicks - one end of a side, its other end, then the height',
    editHint: 'Rotated box: four corners kept square to each other, turned to fit',
  },
  polygon: {
    label: 'Draw as an outline', article: 'a polygon', icon: <PolygonIcon />,
    hint: 'Outline: a corner per click - click the first corner again to close it',
    editHint: 'Polygon: corners that move on their own - click a side to add one',
  },
}

export function PageViewerPage() {
  const { canEdit: mayEdit, user } = useAuth()
  const { hotkeys: hk, keyboard: vkbd, keyboardMode, keyboardSource, pageOverlays, lineFill: lineFillChoice,
          dimNearby,
          save: saveSettings } = useSettings()
  const { id, pageId } = useParams<{ id: string; pageId: string }>()
  const jobId = id!
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  const reviewParam = searchParams.get('review')
  const reviewMode = reviewParam !== null
  const maxConf = Number(reviewParam) || 0.85
  // Reviewing what one run changed, from its history, rather than what the models doubted.
  const reviewRun = Number(searchParams.get('run')) || null
  const [queue, setQueue] = useState<ReviewQueue | null>(null)
  const pendingLine = useRef<number | null>(null)
  const armedFor = useRef<string | null>(null)
  // Page whose first line should be focused as soon as its lines arrive. Holds the page
  // id rather than a flag, so a page with nothing on it cannot leave it armed for the next.
  const pendingFirstLine = useRef<number | null>(null)
  const [job, setJob] = useState<JobDetail | null>(null)
  // What the OCR model resizes a line to, for the loupe. Null until a run has recorded it.
  const [ocrModel, setOcrModel] = useState<RegistryModel | null>(null)
  // What the server last sent. What is shown is this with every edit not yet in it laid
  // on top, so an edit shows the moment it is made and never waits for the server (#72).
  const [basePage, setPage] = useState<PageDetail | null>(null)
  // Correcting, checking a line, a box or a page and running models are an Editor's;
  // discarding checked lines is a Manager's. Read off the
  // page payload as soon as it lands so checking never waits on the full dataset payload.
  const myRole = basePage?.my_role ?? job?.my_role
  const canWork = reaches(myRole, 'editor')
  const canManage = reaches(myRole, 'manager')
  // A keyer of a double-keyed page types its text and nothing else, and once both keyers
  // are in, nothing at all: a Manager or another Editor settles and signs off the page.
  const keyer = !!user && !!basePage?.keying?.keyers.includes(user)
  const canEdit = mayEdit && canWork && (!keyer || !!basePage?.keying?.open)
  const canEditShape = canEdit && !keyer
  const canReread = canEditShape
  const canCheck = reaches(myRole, 'editor') && !keyer
  const canTick = canEdit && keyer
  const queueHooks = useRef<QueueHooks>({ onRefused: () => undefined, onIdle: () => undefined })
  const [edits] = useState(() => new EditQueue<PageDetail>({
    onRefused: (label, error) => queueHooks.current.onRefused(label, error),
    onIdle: () => queueHooks.current.onIdle(),
  }))
  const [queueVersion, setQueueVersion] = useState(0)
  useEffect(() => edits.subscribe(() => setQueueVersion((v) => v + 1)), [edits])
  const [eraseOverlay, setEraseOverlay] = useState<LineEraseOverlay | null>(null)
  const queuedPage = useMemo(() => (basePage ? edits.view(basePage, basePage.id) : null),
    [basePage, edits, queueVersion])
  const page = useMemo(() => applyLineEraseOverlay(queuedPage, eraseOverlay),
    [queuedPage, eraseOverlay])
  const pageAssignee = job?.pages.find((p) => p.id === page?.id)?.assignee ?? null
  // What a sign-off waits for: the page's lines still unchecked, a container's own aside (#36).
  const [uncheckedLines, untickedLines] = useMemo(() => {
    const lines = (page?.elements ?? []).filter((e) => e.kind !== 'container').flatMap((e) => e.lines)
    return [lines.filter((l) => !l.checked).length, lines.filter((l) => l.keyer_done === false).length]
  }, [page])
  const [book] = useState(() => new RevisionBook())
  const [lineQueue] = useState(() => keyedQueue())
  const [candidates, setCandidates] = useState<LineCandidate[]>([])
  // Which of the active line's readings the arrows are on, if any.
  const [readingCursor, setReadingCursor] = useState<number | null>(null)

  const candidatesByLine = useMemo(() => {
    const byLine = new Map<number, LineCandidate[]>()
    for (const candidate of candidates) {
      if (candidate.line_id === null || candidate.dismissed) continue
      const held = byLine.get(candidate.line_id)
      if (held) held.push(candidate)
      else byLine.set(candidate.line_id, [candidate])
    }
    return byLine
  }, [candidates])
  // What every reader made of one line, anchored to the badge that opened it. Held in
  // state rather than looked up on render: the list scrolls, the panel does not.
  const [readings, setReadings] = useState<
    { rows: Reading[]; top: number; right: number; pinned?: boolean; removable?: boolean } | null>(null)
  const [error, setError] = useState<string | null>(null)
  useAutoClear(error, setError)
  const [stage, setStage] = useState<Stage>('enter')
  const [showLayout, setShowLayout] = useState(pageOverlays.layout)
  const [showLinePolys, setShowLinePolys] = useState(pageOverlays.lines)
  const [selectedId, setSelectedId] = useState<number | null>(null)
  const [hoveredEl, setHoveredEl] = useState<number | null>(null)
  // Per-region visibility, unlike `hidden` which switches a whole class. Ids are
  // page-scoped, so this resets with the page rather than persisting.
  const [hiddenEls, setHiddenEls] = useState<Set<number>>(new Set())
  const [grouping, setGrouping] = useState<ObjectGrouping>('order')
  const [sheetOpen, setSheetOpen] = useState(false)
  const [hoveredLine, setHoveredLine] = useState<number | null>(null)
  const [activeLine, setActiveLine] = useState<number | null>(null)
  const [showLabels, setShowLabels] = useState(pageOverlays.labels)
  const [showConfidence, setShowConfidence] = useState(pageOverlays.confidence)
  const [showOrder, setShowOrder] = useState(pageOverlays.order)
  // Tints every shape on the scan, in the view and in edit mode alike.
  const [showFill, setShowFill] = useState(() => localStorage.getItem(FILL_KEY) === '1')
  useEffect(() => {
    localStorage.setItem(FILL_KEY, showFill ? '1' : '0')
  }, [showFill])
  const [sortMode, setSortMode] = useState<SortMode>('reading')
  const [lineSort, setLineSort] = useState<'reading' | 'line' | 'min' | 'avg'>('reading')
  const [editingId, setEditingId] = useState<number | null>(null)
  const [draft, setDraft] = useState('')
  // The revision the current edit started from. A live reload may refresh the line
  // underneath the draft; the save still has to be judged against what was read.
  const [editBase, setEditBase] = useState(0)
  const [conflict, setConflict] = useState<Conflict | null>(null)
  const [resolving, setResolving] = useState(false)
  // Manual rotations not yet persisted; kept frontend-side and saved when the line is checked.
  const [pendingOrient, setPendingOrient] = useState<Map<number, number>>(new Map())
  const [editing, setEditing] = useState(false)
  // A phone reads the page as its lines, without the scan beside them: a line opens its
  // scan in a sheet instead. The editor is not for a phone: a tablet turned upright
  // while editing, narrow enough to be one, gets a note in its place.
  const phone = useIsPhone()
  const textOnly = phone
  const [sheetFor, setSheetFor] = useState<number | 'page' | null>(null)
  // Which of selectedId / activeLine the one editor is currently acting on.
  const [selKind, setSelKind] = useState<'element' | 'line'>('element')
  const [mergeSet, setMergeSet] = useState<Set<number>>(new Set())
  const mergeKind = useRef<'element' | 'line'>('element')
  // The scissors: armed with s, they cut the selection along a drawn stroke, or straight
  // across it at a click. `cutPos` is the hovering pointer, for the preview.
  const [cutArmed, setCutArmed] = useState(false)
  const [cutPos, setCutPos] = useState<Pt | null>(null)
  const [lineDraft, setLineDraft] = useState<LineDraft | null>(null)
  const [boxDraft, setBoxDraft] = useState<Pt | null>(null)
  const [linePenShape, setLinePen] = useState<LinePenShape>(getLinePenShape)
  // Not remembered across a reload, unlike the pen class: the editor opens in Select, where
  // a click picks what it lands on, because the pen draws wherever it is put down.
  const [tool, setTool] = useState<Tool>('select')
  // Space or Alt held over any tool is the hand: the pane pans and nothing draws or
  // selects. Held, not switched - `tool` itself never moves, so letting go always puts
  // the real tool back and a keyup that goes missing cannot strand the editor.
  const [spaceHeld, setSpaceHeld] = useState(false)
  const [altHeld, setAltHeld] = useState(false)
  // Ctrl (or Cmd) held with the Draw tool draws over the selected shape: its handles go
  // away until the key is let go.
  const [ctrlHeld, setCtrlHeld] = useState(false)
  // On-screen touch/stylus equivalents for keyboard modifiers and right-click actions.
  const [multiToggle, setMultiToggle] = useState(false)
  const [freeToggle, setFreeToggle] = useState(false)
  const [snapToggle, setSnapToggle] = useState(false)
  const [eraseCheckedToggle, setEraseCheckedToggle] = useState(false)
  const [removeVertexMode, setRemoveVertexMode] = useState(false)
  const touchModsRef = useRef({ free: false, snap: false })
  touchModsRef.current = { free: freeToggle, snap: snapToggle }
  const [fingerDraws, toggleFingerDraws] = useFingerDraws()
  const hasTouch = useHasTouch()
  const coarse = useIsCoarse()
  useEffect(() => {
    if (editing) return
    setMultiToggle(false)
    setFreeToggle(false)
    setSnapToggle(false)
    setEraseCheckedToggle(false)
    setRemoveVertexMode(false)
  }, [editing])
  // A traced shape carries a handle every few millimetres, each larger under a finger, so a
  // stroke set down beside it would bend it instead: there the pen only draws.
  const penOnlyDraws = coarse && tool === 'draw' && !removeVertexMode
  const forcingDraw = tool === 'draw' && (ctrlHeld || freeToggle)
  const handKey = tool === 'hand' || spaceHeld || altHeld
  // The corners clicked so far, first one first. Closed by clicking that first corner again.
  const [polyDraft, setPolyDraft] = useState<Ring | null>(null)
  const polyFinishable = (polyDraft?.length ?? 0) >= 3
  // How many corners were clicked before a freehand stroke began: those keep their dots
  // while the stroke itself is drawn as a line.
  const [strokeFrom, setStrokeFrom] = useState<number | null>(null)
  const [drawCursor, setDrawCursor] = useState<Pt | null>(null)
  const [brushRadius, setBrushRadius] = useState(() => clampBrush(Number(localStorage.getItem(BRUSH_KEY)) || 20))
  useEffect(() => {
    localStorage.setItem(BRUSH_KEY, String(brushRadius))
  }, [brushRadius])
  // Where the brush circle sits, in page coordinates. Null when the pointer is off the scan.
  const [brushAt, setBrushAt] = useState<Pt | null>(null)
  // What the last sweep did, in the footer's notice slot: the sentence beside it says
  // what the tool does, this says what it just did.
  const [erasedNotice, setErasedNotice] = useState<Notice | null>(null)
  const [hidden, setHidden] = useState<Set<string>>(() => getHiddenClasses())
  // Which of those a category's eye hid, so showing the category brings back only them.
  const [hiddenByGroup, setHiddenByGroup] = useState<Set<string>>(() => getGroupHiddenClasses())
  const [ocrFrac, setOcrFracState] = useState(getOcrFrac)
  const [readingsFrac, setReadingsFracState] = useState(getReadingsFrac)
  const [readingsOpen, setReadingsOpenState] = useState(getReadingsOpen)
  const [kbSize, setKbSize] = useState(getKeyboardSize)
  const [kbPlace, setKbPlace] = useState(getKeyboardPlace)
  const [kbSnap, setKbSnap] = useState(false)
  const [loupeH, setLoupeH] = useState(getLoupeHeight)
  const lastFrac = useRef(0.5)
  const contentRef = useRef<HTMLDivElement>(null)
  const [runningJob, setRunningJob] = useState(false)
  const [readOpen, setReadOpen] = useState(false)
  const [removeOpen, setRemoveOpen] = useState(false)
  // Progress of a language-model run while one is in flight, so triggering a read from
  // here shows something happening rather than nothing at all.
  const [reading, setReading] = useState<LlmReadStatus | null>(null)
  // The reading a drop or a click is about to give a line, and the line under the pointer
  // while one is being dragged. Held in a ref as well: a drop can land before React has
  // re-rendered the rows that a state-gated handler would live on, and then goes nowhere.
  const [armed, setArmed] = useState<LineCandidate | null>(null)
  const armedRef = useRef<LineCandidate | null>(null)
  const [dropLine, setDropLine] = useState<number | null>(null)
  const [dragView, setDragView] = useState<Drag | null>(null)
  const [penClass, setPen] = useState(getPenClass())
  // The pen says what Draw would draw, and nothing more: it is remembered between
  // visits, so every other tool has to behave the same whichever pen was left loaded.
  const drawingLines = tool === 'draw' && penClass === LINE_CLASS
  // How free this dataset's layout elements may be; above Aligned each keeps an outline.
  const shapeLevel = job?.layout_shape ?? 'box'
  const outlines = shapeLevel !== 'box'
  // Each layout pen remembers its shape - a box, a rotated box or an outline - within what
  // the dataset allows.
  const [penShapes, setPenShapes] = useState<Record<string, ElementShape>>(getElementPenShapes)
  const penShapeOf = (className: string): ElementShape => {
    const remembered = penShapes[className] ?? 'box'
    return withinLevel(remembered, shapeLevel) ? remembered : 'box'
  }
  const elementPenShape = penShapeOf(penClass)
  const drawingLayout = tool === 'draw' && penClass !== LINE_CLASS && outlines
  const drawingOutlines = drawingLayout && elementPenShape === 'polygon'
  const drawingTurnedBox = drawingLayout && elementPenShape === 'rotated'
  // What the pen in hand draws in, for its previews.
  const penColour = drawingLines ? LINE_CLASS : penClass
  const [layoutClasses, setLayoutClasses] = useState<string[]>([])
  // The dataset's container classes, which the pen panel lists apart from content.
  const [containerClasses, setContainerClasses] = useState<Set<string>>(new Set())
  const dragRef = useRef<Drag | null>(null)
  const clickCycle = useRef({ x: -1, y: -1, index: 0 })
  const overlayBox = useRef<HTMLDivElement>(null)
  const drag = usePointerDrag(overlayBox, FINGER_SLOP_PX)
  const divider = useRef<HTMLDivElement>(null)
  const dividerDrag = usePointerDrag(divider)
  // The keyboard's handles capture the pointer themselves: a capture elsewhere would send
  // their double-clicks there.
  const kbHandle = useRef<HTMLSpanElement | null>(null)
  const kbMoveDrag = usePointerDrag(kbHandle)
  const kbGrip = useRef<HTMLSpanElement | null>(null)
  const kbResizeDrag = usePointerDrag(kbGrip)
  // The panel the readings and the lines share, measured when their divider is dragged.
  const listRef = useRef<HTMLDivElement | null>(null)
  const rowRefs = useRef<Map<number, HTMLDivElement>>(new Map())
  const plainPane = useRef<HTMLDivElement>(null)
  const overlayPane = useRef<HTMLDivElement>(null)
  // The scan the panes draw, as its pyramid: rebuilt only when the page or its way up
  // changes, because a new object here reopens the viewer.
  const scanId = page?.id
  const scanTurn = page?.rotation
  const scanW = page?.width
  const scanH = page?.height
  const scan = useMemo(
    () => (scanId && scanW && scanH
      ? { tiles: tilesUrl(scanId, scanTurn), width: scanW, height: scanH }
      : null),
    [scanId, scanTurn, scanW, scanH],
  )
  const { readoutRef, publish: publishZoom } = useZoomReadout()
  // How many screen pixels one pixel of the scan is drawn at, for the readout and the
  // geometry, and how far the view is from the fitted page, which is what the brush is
  // measured against: 1 with the page at the pane's width, whatever the scan's resolution.
  // Both kept in refs so that zooming re-renders nothing; the brush's one goes into state
  // only while the eraser is in hand, when the circle on the glass has to follow it.
  const scaleRef = useRef(1)
  const fitZoomRef = useRef(1)
  const [brushScale, setBrushScale] = useState(1)
  const onSize = useCallback((w: number, _h: number, zoom: number) => {
    if (!scanW) return
    scaleRef.current = w / scanW
    fitZoomRef.current = zoom
    publishZoom(scaleRef.current)
    if (tool === 'erase') setBrushScale(zoom)
  }, [scanW, publishZoom, tool])
  useEffect(() => {
    if (tool === 'erase') setBrushScale(fitZoomRef.current)
  }, [tool])
  const brushPx = brushOnGlass(brushRadius, brushScale)
  // Shift+wheel over the scan sizes the eraser's brush, so the hand never has to leave the
  // page for the slider. With any other tool in hand the turn stays the surface's.
  const onShiftWheel = (notch: 1 | -1) => {
    if (tool !== 'erase' || handKey) return false
    setBrushRadius((px) => stepBrush(px, notch))
    return true
  }
  const surfaceFinger = editing && fingerDraws && !handKey
    ? { busy: drag.isDragging, drop: () => drag.cancel(true) } : null
  const { setZoom, setScale, setRotation, centerOn, toPage, screenDistance: pageDistance, register,
          onPanStart, onPanMove, onPanEnd, fingerProps, wheelHeld } =
    useImageSurface(scan, { min: 0.25, max: 8, grab: handKey, rotate: true, finger: surfaceFinger, onSize, onShiftWheel })
  // The wheel button pans whatever tool is in hand, so while it is down the hand is held.
  const handTool = handKey || wheelHeld
  // Back to the scan at the pane's width, the right way up: the way out of a turn nobody
  // meant to make, and of a zoom they are done with.
  const resetView = useCallback(() => {
    setZoom(1)
    setRotation(0)
  }, [setZoom, setRotation])
  // Double-click is a drawing and selecting gesture while editing - it finishes a polygon,
  // and two clicks in a row are two steps through what is under the cursor. Resetting the
  // view on top of that fights the editor, and a click that misses the scan by a few
  // pixels lands on the pane and refits the page under the hand. The 1x button and the
  // zoom cluster are how the view is reset; they are always there.
  const resetOnDoubleClick = editing ? undefined : resetView
  const plainRefs = register('plain')
  const overlayRefs = register('overlay')
  // The annotated pane's box is both what the surface holds over the scan and what every
  // overlay coordinate is measured against, so the two refs land through one callback.
  const overlayBoxRef = useCallback(
    (el: HTMLDivElement | null) => {
      overlayBox.current = el
      overlayRefs.box(el)
    },
    [overlayRefs],
  )

  useEffect(() => {
    setJob(null)
    let live = true
    getJob(jobId).then((next) => { if (live) setJob(next) }).catch((e: Error) => { if (live) setError(e.message) })
    listModels()
      .then(({ models }) => {
        if (live) setOcrModel(models.find((m) => m.task === 'ocr' && m.is_default) ?? null)
      })
      .catch(() => undefined)
    return () => { live = false }
  }, [jobId])

  // A page that answers after the viewer has turned to another is not shown over it.
  const routePageId = useRef(pageId)
  routePageId.current = pageId
  const showPage = useCallback((p: PageDetail) => {
    if (String(p.id) === routePageId.current) setPage(p)
  }, [])

  useEffect(() => {
    setPage(null)
    setCandidates([])
    setSelectedId(null)
    setHoveredEl(null)
    setHiddenEls(new Set())
    setHoveredLine(null)
    setActiveLine(null)
    setEditingId(null)
    setMergeSet(new Set())
    setConflict(null)
    setResolving(false)
    setArmed(null)
    armedRef.current = null
    setDropLine(null)
    setReading(null)
    setReadings(null)
    setReadingCursor(null)
    setCutArmed(false)
    setCutPos(null)
    setSheetFor(null)
    setPendingOrient(new Map())
    setEraseOverlay(null)
    setErasedNotice(null)
    setDragView(null)
    setLineDraft(null)
    setBoxDraft(null)
    setPolyDraft(null)
    setStrokeFrom(null)
    let live = true
    getPage(jobId, pageId!).then(showPage).catch((e: Error) => { if (live) setError(e.message) })
    // Every reading this page has ever had, so a line can be chosen from rather than typed.
    getPageCandidates(Number(pageId))
      .then((res) => { if (live) setCandidates(res.candidates) })
      .catch(() => undefined)
    return () => { live = false }
  }, [jobId, pageId, showPage])

  useEffect(() => {
    const t = setTimeout(() => setStage((s) => (s === 'enter' ? 'page' : s)), 50)
    return () => clearTimeout(t)
  }, [])

  useEffect(() => {
    if (!reviewMode) return
    let live = true
    setShowLinePolys(true)
    getReviewQueue(jobId, maxConf, reviewRun)
      .then((q) => { if (live) setQueue(q) })
      .catch((e: Error) => { if (live) setError(e.message) })
    return () => { live = false }
  }, [reviewMode, jobId, maxConf, reviewRun])

  const openIdx = page?.idx
  const orderedPages = useMemo(
    () => (job ? job.pages.filter((p) => !p.deleted && !isUncounted(p)).sort((a, b) => a.idx - b.idx) : []),
    [job],
  )
  const elements = useMemo(
    () =>
      page
        ? page.elements
            .filter((e) => e.kind === 'content' && !DECORATIVE.has(e.class_name))
            .sort((a, b) => a.order_idx - b.order_idx)
        : [],
    [page],
  )
  const containers = useMemo(
    () =>
      page
        ? page.elements.filter((e) => e.kind === 'container' || DECORATIVE.has(e.class_name))
        : [],
    [page],
  )
  const pageLines = useMemo(() => {
    if (!page) return []
    // Layout reading order, not geometric: Page.traverse() ordered the elements
    // column by column, so a naive top-to-bottom sort would read across the
    // Schematismus' columns instead of down each one. Lines outside every box sit in
    // orphan buckets the server places between the boxes they stand between.
    return [...page.elements]
      .filter((e) => e.kind !== 'container')
      .sort((a, b) => a.order_idx - b.order_idx)
      .flatMap((e) => [...e.lines].sort((a, b) => a.order_idx - b.order_idx))
  }, [page])
  // By place on the whole page, so hiding lines or opening one box recolours nothing.
  const lineFill = useMemo(() => {
    const tints = LINE_FILLS[lineFillChoice]
    return new Map(pageLines.map((l, i) => [l.id, tints[i % tints.length]]))
  }, [pageLines, lineFillChoice])
  // How far the OCR fell from what people settled on, over the lines they have checked
  // off - the same set a training snapshot is cut from, so the page says what it is about
  // to contribute. Recomputed from the lines in hand, so a correction moves it at once.
  const accuracy = useMemo(
    () => errorRates(pageLines
      .filter((l) => l.checked && l.check_source !== 'llm' && wasRead(l))
      .map((l) => ({ reference: l.corrected_text ?? l.text ?? '', hypothesis: l.text ?? '' }))),
    [pageLines],
  )
  // In edit mode every non-orphan element is selectable, minus any class the user
  // has hidden. Outside edit mode it stays the read-only content set.
  const selectable = useMemo(
    () =>
      editing
        ? page?.elements.filter(
          (e) => isEditable(e) && !hidden.has(e.class_name) && !hiddenEls.has(e.id)) ?? []
        : elements,
    [editing, page, elements, hidden, hiddenEls],
  )
  // Everything the region list shows: hidden entries stay listed (dimmed), which
  // is the only way back from having hidden them.
  const regionElements = useMemo(
    () => (page?.elements.filter(isEditable) ?? []).sort((a, b) => a.order_idx - b.order_idx),
    [page],
  )
  // Numbered by place among the boxes, so the unassigned runs read between them leave no gaps.
  const boxNumber = useMemo(
    () => new Map(regionElements.filter((e) => e.kind === 'content').map((e, i) => [e.id, i + 1])),
    [regionElements],
  )
  const unassignedLines = useMemo(
    () => (page?.elements ?? []).filter((e) => e.kind === 'orphan').reduce((n, e) => n + e.lines.length, 0),
    [page],
  )
  const unhiddenLines = useMemo(() => {
    if (hidden.has(LINE_CLASS)) return []
    if (hiddenEls.size === 0) return pageLines
    const hiddenLineIds = new Set(
      (page?.elements ?? []).filter((e) => hiddenEls.has(e.id)).flatMap((e) => e.lines.map((l) => l.id)))
    return pageLines.filter((l) => !hiddenLineIds.has(l.id))
  }, [hidden, hiddenEls, page, pageLines])
  // With the focus key on, the scan holds the shape being worked on and nothing else: what
  // is not drawn is not hit, swept or erased either.
  const [focusing, setFocusing] = useFocusKey(hk.focusShape, editing)
  const drafting = !!(lineDraft || boxDraft || polyDraft) || dragView?.mode === 'new' || dragView?.mode === 'lside'
  const inHand = useCallback((kind: 'element' | 'line', id: number) => !drafting && (
    (selKind === kind && id === (kind === 'element' ? selectedId : activeLine))
    || (mergeKind.current === kind && mergeSet.has(id))
  ), [drafting, selKind, selectedId, activeLine, mergeSet])
  const visibleLines = useMemo(
    () => (focusing ? unhiddenLines.filter((l) => inHand('line', l.id)) : unhiddenLines),
    [focusing, unhiddenLines, inHand])
  const visibleElements = useMemo(
    () => (focusing ? selectable.filter((el) => inHand('element', el.id)) : selectable),
    [focusing, selectable, inHand])
  // The brush takes exactly what is drawn: a line on the scan can be swept whatever its
  // region's class, and one the eye has taken off cannot.
  const drawnLineIds = useMemo(() => new Set(visibleLines.map((l) => l.id)), [visibleLines])
  // Derived, never stored: a parallel snapshot drifts from `page` the moment
  // geometry is edited, leaving the class label behind the moved rect.
  const selected = useMemo(
    () => (selectedId === null ? null : (selectable.find((e) => e.id === selectedId) ?? null)),
    [selectable, selectedId],
  )
  const selectedLines = useMemo(
    () => (selected ? [...selected.lines].sort((a, b) => a.order_idx - b.order_idx) : []),
    [selected],
  )
  const lineParent = useMemo(() => {
    const m = new Map<number, PageElement>()
    page?.elements.forEach((e) => e.lines.forEach((l) => m.set(l.id, e)))
    return m
  }, [page])
  const reviewLines = useMemo(() => {
    if (!queue || !page) return []
    const byId = new Map<number, Line>()
    page.elements.forEach((e) => e.lines.forEach((l) => byId.set(l.id, l)))
    return queue.lines
      .filter((q) => q.page_id === page.id)
      .map((q) => byId.get(q.id))
      .filter((l): l is Line => l !== undefined)
  }, [queue, page])
  const queuePosition = queue ? queue.lines.findIndex((l) => l.id === activeLine) : -1
  // The line whose text is open in the editor wins over the mouse: otherwise drifting
  // the cursor across the scan swaps the loupe out from under what is being typed.
  const focusLine = useMemo(() => {
    const id = editingId ?? hoveredLine ?? activeLine
    return id === null ? null : (pageLines.find((l) => l.id === id) ?? null)
  }, [editingId, hoveredLine, activeLine, pageLines])
  const listLines = useMemo(
    () =>
      sortMode === 'confidence'
        ? [...selectedLines].sort(
            (a, b) => (a.confidence ?? Number.POSITIVE_INFINITY) - (b.confidence ?? Number.POSITIVE_INFINITY),
          )
        : selectedLines,
    [selectedLines, sortMode],
  )
  // Per-entry confidence aggregates, for sorting the flat list by how shaky an entry is.
  const elemAgg = useMemo(() => {
    const m = new Map<number, { min: number; avg: number }>()
    page?.elements.forEach((e) => {
      const vals = e.lines.map((l) => l.confidence).filter((c): c is number => c !== null)
      m.set(e.id, {
        min: vals.length ? Math.min(...vals) : Number.POSITIVE_INFINITY,
        avg: vals.length ? vals.reduce((s, v) => s + v, 0) / vals.length : Number.POSITIVE_INFINITY,
      })
    })
    return m
  }, [page])
  const sortedPageLines = useMemo(() => {
    if (lineSort === 'reading') return pageLines
    if (lineSort === 'line')
      return [...pageLines].sort(
        (a, b) => (a.confidence ?? Number.POSITIVE_INFINITY) - (b.confidence ?? Number.POSITIVE_INFINITY),
      )
    // Group by entry, worst/average first; a stable sort keeps each entry's lines in reading order.
    const agg = (l: Line) => elemAgg.get(lineParent.get(l.id)?.id ?? -1)?.[lineSort] ?? Number.POSITIVE_INFINITY
    return [...pageLines].sort((a, b) => agg(a) - agg(b))
  }, [pageLines, lineSort, elemAgg, lineParent])
  const selectedNo = selected ? elements.findIndex((e) => e.id === selected.id) + 1 : 0

  // While any line is awaiting its batched re-OCR, poll so the fresh read + cleared
  // spinner appear without a manual refresh.
  const anyReprocessing = useMemo(() => pageLines.some((l) => l.needs_ocr), [pageLines])
  const pollReprocessing = useCallback(() => {
    const origin = pageId
    if (!origin) return
    getPage(jobId, origin)
      .then((next) => { if (routePageId.current === origin) showPage(next) })
      .catch(() => undefined)
  }, [jobId, pageId, showPage])
  usePolling(pollReprocessing, 4000, anyReprocessing)

  const showLines = stage !== 'element' && showLinePolys
  // The OCR list is shown in every loaded view now, so line nav and the loupe apply throughout.
  const canLineNav = stage !== 'enter'
  const inElement = stage === 'element'
  const orderCenters = useMemo<[number, number][]>(() => {
    if (showLines) return pageLines.map((l) => polyCenter(l.polygon))
    if (inElement) return selectedLines.map((l) => polyCenter(l.polygon))
    return elements.map((el) => [(el.bbox[0] + el.bbox[2]) / 2, (el.bbox[1] + el.bbox[3]) / 2])
  }, [showLines, inElement, pageLines, selectedLines, elements])
  // The marked-up scan and the OCR list are the two visible panes in every view; the
  // strip no longer slides when toggling Layout/Lines - only the overlay on the scan
  // changes. (The clean-scan pane stays mounted off-screen for the load-in fade.)
  const stripTransform = 'translateX(-33.3333%)'

  const backToPage = () => {
    setStage('page')
    setHoveredLine(null)
    setActiveLine(null)
    setEditingId(null)
  }

  // An element nobody has selected has nothing to list, however the selection went -
  // deleted, undone, or let go of - so the readings are the page's again.
  useEffect(() => {
    if (stage === 'element' && selectedId === null) setStage('page')
  }, [stage, selectedId])

  // Turning the line overlay on inside an element steps back out, so it is visible.
  const toggleLinePolys = () => {
    if (!showLinePolys && stage === 'element') backToPage()
    setShowLinePolys((v) => !v)
  }

  const setCrumbs = useSetCrumbs()
  const backRef = useRef(backToPage)
  backRef.current = backToPage
  const jobName = job?.name
  const pageNo = page ? page.idx + 1 : null
  const inElementCrumb = stage === 'element' && selectedNo > 0
  useEffect(() => {
    const crumbs: Crumb[] = [{ label: jobName ?? 'Dataset', to: `/jobs/${jobId}` }]
    if (pageNo && inElementCrumb) {
      crumbs.push({ label: `Page ${pageNo}`, onClick: () => backRef.current() })
      crumbs.push({ label: `Element ${selectedNo}` })
    } else if (pageNo) {
      crumbs.push({ label: `Page ${pageNo}` })
    }
    setCrumbs(crumbs)
    return () => setCrumbs([])
  }, [setCrumbs, jobName, jobId, pageNo, inElementCrumb, selectedNo])

  const { onPage, onTarget } = usePresence()
  // The line being read, the box in hand and a gathered set are all shared, so a colleague
  // sees a clash coming before either of them saves.
  const held: { kind: 'line' | 'element'; id: number }[] = [
    ...(activeLine !== null ? [{ kind: 'line' as const, id: activeLine }] : []),
    ...(selKind === 'element' && selectedId !== null ? [{ kind: 'element' as const, id: selectedId }] : []),
    ...[...mergeSet].map((id) => ({ kind: mergeKind.current, id })),
  ].filter((t, i, all) => all.findIndex((o) => o.kind === t.kind && o.id === t.id) === i)
    // A sweep can gather more than a heartbeat carries; the first of them stand for it.
    .slice(0, PRESENCE_TARGETS_MAX)
  usePresenceLocation(page
    ? { job_id: jobId, page_id: page.id, editing: editing || editingId !== null, targets: held }
    : { job_id: jobId })
  // Each box someone else holds on this page, once per person.
  const heldByOthers = page ? [...new Map(onPage(page.id).flatMap((entry) => entry.targets
    .filter((t) => t.kind === 'element')
    .map((t) => [`${entry.username}:${t.id}`, { username: entry.username, id: t.id }] as const))).values()] : []

  const selectElement = (el: PageElement) => {
    setSelectedId(el.id)
    setHoveredLine(null)
    setActiveLine(null)
    setEditingId(null)
    setStage('element')
  }

  const applyLine = (updated: Line) => {
    const patch = (el: PageElement): PageElement =>
      el.lines.some((l) => l.id === updated.id)
        ? { ...el, lines: el.lines.map((l) => (l.id === updated.id ? updated : l)) }
        : el
    setPage((p) => (p ? { ...p, elements: p.elements.map(patch) } : p))
  }

  const applyElement = (updated: PageElement) =>
    setPage((p) => (p ? { ...p, elements: p.elements.map((e) => (e.id === updated.id ? updated : e)) } : p))

  // Manual rotate spins instantly (CSS over the aligned base crop) and triggers no
  // re-OCR, but the turn itself is written straight away: it decides what the model
  // reads and what the training crop looks like, and leaving it in the browser until
  // the line happened to be checked lost it on every page turn.
  const lineOrient = (line: Line) => pendingOrient.get(line.id) ?? line.orientation

  const forgetPending = (lineId: number) =>
    setPendingOrient((m) => {
      const next = new Map(m)
      next.delete(lineId)
      return next
    })

  const rotateLine = async (line: Line | null, dir: 1 | -1 = 1) => {
    if (!line || !canEditShape) return
    const turned = ((((lineOrient(line) || 0) + dir * 90) % 360) + 360) % 360
    setPendingOrient((m) => new Map(m).set(line.id, turned))
    try {
      const saved = await patchLineOrientation(line.id, turned)
      applyLine(saved)
      recordEdit(saved.span)
    } catch (e) {
      setError((e as Error).message)
    }
    forgetPending(line.id)
  }

  const reocrOneLine = async (line: Line) => {
    const pend = pendingOrient.get(line.id)
    try {
      // Bake a pending manual rotation into the DB first, so the model re-reads the
      // rotated crop - orientation otherwise only persists when the line is checked.
      if (pend !== undefined && pend !== line.orientation) await patchLineOrientation(line.id, pend)
      applyLine(await reocrLine(line.id))
      if (pend !== undefined) {
        setPendingOrient((m) => {
          const next = new Map(m)
          next.delete(line.id)
          return next
        })
      }
    } catch (e) {
      setError((e as Error).message)
    }
  }

  const patchLineInState = (lineId: number, patch: Partial<Line>) => {
    setPage((p) => (p ? {
      ...p,
      elements: p.elements.map((el) => (
        el.lines.some((l) => l.id === lineId)
          ? { ...el, lines: el.lines.map((l) => (l.id === lineId ? { ...l, ...patch } : l)) }
          : el
      )),
    } : p))
  }

  const toggleLineChecked = async (line: Line, checked: boolean) => {
    if (!canCheck) return
    const pend = pendingOrient.get(line.id)
    const orientation = checked && pend !== undefined ? pend : undefined // persist rotation on check
    patchLineInState(line.id, { checked, ...(orientation !== undefined ? { orientation } : {}) })
    try {
      await lineQueue(line.id, async () => {
        const id = await edits.whenReal(line.id)
        const saved = await setLineChecked(id, checked, orientation)
        book.note('line', id, saved.revision)
        applyLine(saved)
      })
      if (pend !== undefined) {
        setPendingOrient((m) => {
          const next = new Map(m)
          next.delete(line.id)
          return next
        })
      }
    } catch (e) {
      patchLineInState(line.id, { checked: !checked, ...(orientation !== undefined ? { orientation: line.orientation } : {}) })
      setError((e as Error).message)
    }
  }

  const toggleLineDone = async (line: Line, done: boolean) => {
    if (!canTick) return
    patchLineInState(line.id, { keyer_done: done })
    try {
      await lineQueue(line.id, async () => applyLine(await setLineKeyerDone(line.id, done)))
    } catch (e) {
      patchLineInState(line.id, { keyer_done: !done })
      setError((e as Error).message)
    }
  }

  const toggleElementChecked = async (el: PageElement, checked: boolean) => {
    if (!canCheck) return
    const prev = el
    const mark = (t: PageElement): PageElement =>
      t.id === el.id ? { ...t, checked, lines: t.lines.map((l) => ({ ...l, checked })) } : t
    setPage((p) => (p ? { ...p, elements: p.elements.map(mark) } : p))
    try {
      const realId = await edits.whenReal(el.id)
      applyElement(await setElementChecked(realId, checked))
    } catch (e) {
      setPage((p) => (p ? { ...p, elements: p.elements.map((t) => (t.id === prev.id ? prev : t)) } : p))
      setError((e as Error).message)
    }
  }

  useEffect(() => {
    if (!id) return
    let live = true
    getJobLayoutClasses(id).then(({ classes }) => {
      if (!live) return
      setLayoutClasses(classes.map((c) => c.name))
      setContainerClasses(new Set(classes.filter((c) => c.role === 'container').map((c) => c.name)))
      // A box is drawn under its stored name and a pen under the class's, which differ for
      // a few Schematismus classes (PageNumber is stored as Pagenumber): colour both.
      setClassColors(Object.fromEntries(classes.flatMap((c) => (c.color ? [[c.name, c.color], [c.stored_as, c.color]] : []))))
    }).catch(() => undefined)
    return () => {
      live = false
      setClassColors({})
    }
  }, [id])

  // What a revert hands back replaces the elements it reached wholesale; a line that went
  // drops out of its element's list, one that came back rides in with it.
  const applyRevert = (result: RevertResult) => {
    const removed = new Set(result.removed_elements)
    const byId = new Map(result.elements.map((e) => [e.id, e]))
    setPage((p) => {
      if (!p) return p
      const kept = p.elements.filter((e) => !removed.has(e.id)).map((e) => byId.get(e.id) ?? e)
      const present = new Set(kept.map((e) => e.id))
      return {
        ...p,
        reading_order: result.reading_order,
        fit_boxes: result.fit_boxes,
        elements: [...kept, ...result.elements.filter((e) => !present.has(e.id))],
      }
    })
    const touchedLines = new Set(result.elements.flatMap((e) => e.lines.map((l) => l.id)))
    const wasIn = (lineId: number) =>
      page?.elements.some((e) => (byId.has(e.id) || removed.has(e.id)) && e.lines.some((l) => l.id === lineId))
    setActiveLine((cur) => (cur !== null && wasIn(cur) && !touchedLines.has(cur) ? null : cur))
    setSelectedId((cur) => (cur !== null && removed.has(cur) ? null : cur))
  }
  const { record: recordEdit, undo, redo, canUndo, canRedo } = useEditHistory<PageDetail>(
    page?.id, applyRevert, setError, (edit) => edits.push(edit))

  const fail = (e: unknown) => setError((e as Error).message)

  // An edit goes on screen now and to the server in its turn; its span joins the history
  // once the server has answered, and until then undo shows the page as it was before it.
  const pushEdit = (edit: Edit<PageDetail, { span: EditSpan }>) => {
    if (!page) return
    const realId = (id: number) => edits.realId(id)
    const after = edit.apply(page, { id: realId })
    const settled = edits.push(edit)
    recordEdit(settled.then((result) => result.span, () => undefined), localSteps(page, after, realId))
  }
  const editDeps = () => ({ pageId: page!.id, book, aspect, drawsChecked: canCheck })
  const kindOf = (className: string): PageElement['kind'] => (containerClasses.has(className) ? 'container' : 'content')

  queueHooks.current = {
    onRefused: (label, error) => {
      setError(`${label} refused - ${conflictOf(error)?.message ?? (error as Error).message}`)
    },
    onIdle: () => void reloadPage(),
  }

  // A shape picked while it was still being saved stays picked under the id it was given.
  useEffect(() => {
    setSelectedId((cur) => (cur === null ? cur : edits.realId(cur)))
    setActiveLine((cur) => (cur === null ? cur : edits.realId(cur)))
    setMergeSet((cur) => ([...cur].some(isTemporary) ? new Set([...cur].map((id) => edits.realId(id))) : cur))
  }, [edits, queueVersion])

  // Closing the tab with edits still on their way or an unsaved line draft would lose them.
  const hasUnsavedDraft = editingId !== null && (() => {
    const cur = pageLines.find((l) => l.id === editingId)
    return cur !== undefined && !sameText(draft, cur.corrected_text ?? cur.text ?? '')
  })()
  useEffect(() => {
    const onLeave = (e: BeforeUnloadEvent) => {
      if (edits.pending || hasUnsavedDraft) e.preventDefault()
    }
    window.addEventListener('beforeunload', onLeave)
    return () => window.removeEventListener('beforeunload', onLeave)
  }, [edits, hasUnsavedDraft])

  // A colleague's change since the page loaded is not saved over: it is shown instead.
  const guardedSave = useGuardedSave((message) => {
    setError(message)
    void reloadPage()
  }, book)

  // Server-authoritative like saveEdit: validation, order_idx and new ids all
  // live server-side, and during a drag the UI already renders from local state.
  // The reading order a box edit moves arrives with the reload that follows the edit.
  const commitBbox = (id: number, bbox: Bbox) => {
    const loaded = page?.elements.find((e) => e.id === id)
    if (loaded) pushEdit(patchBox(editDeps(), loaded, { bbox }, 'Move box'))
  }

  const commitElementPoly = (id: number, polygon: Ring) => {
    const loaded = page?.elements.find((e) => e.id === id)
    if (loaded) pushEdit(patchBox(editDeps(), loaded, { polygon }, 'Reshape box'))
  }

  const commitClass = (el: PageElement, className: string) => {
    pushEdit(patchBox(editDeps(), el, { class_name: className, kind: kindOf(className) }, 'Change class'))
  }

  const commitDelete = (id: number) => {
    if (!page) return
    pushEdit(deleteRows(editDeps(), page, { elements: [id], lines: [] }))
    setSelectedId((cur) => (cur === id ? null : cur))
  }

  const selectNewBox = (id: number) => {
    setSelKind('element')
    setActiveLine(null)
    setSelectedId(id)
  }

  const commitCreate = (bbox: Bbox) => {
    if (!page || tool !== 'draw') return
    const temp = temporaryId()
    pushEdit(drawBox(editDeps(), temp, penClass, kindOf(penClass), { bbox }))
    selectNewBox(temp)
  }

  // Re-fetch keeps selection: selectedId/activeLine are ids, so `selected`/`selectedLine`
  // recompute against the new page automatically. Only the newest reload is shown, and
  // edits it does not hold yet stay on top of it.
  const reloadSeq = useRef(0)
  const reloadPage = useCallback(async () => {
    const seq = ++reloadSeq.current
    const mark = edits.mark()
    try {
      const fresh = await getPage(jobId, pageId!)
      if (seq !== reloadSeq.current) return
      edits.absorb(mark)
      showPage(fresh)
    } catch (e) {
      if (seq === reloadSeq.current) setError((e as Error).message)
    }
  }, [jobId, pageId, showPage, edits])

  // A signed-off page never has an unchecked line on the server: one losing its check took the
  // sign-off back there (#36), so the page is read again rather than go on showing it signed off.
  const shownSignedOff = basePage?.review.state === 'signed_off'
  useEffect(() => {
    if (shownSignedOff && uncheckedLines > 0) void reloadPage()
  }, [shownSignedOff, uncheckedLines, reloadPage])

  // Turning is done to the scan rather than to the view of it, so everything on the page
  // moved and the whole page is read again.
  const turnScan = async (degrees: number) => {
    if (!page) return
    try {
      await turnPage(page.id, degrees)
      await reloadPage()
    } catch (e) {
      setError((e as Error).message)
    }
  }

  // Every reading on offer for the page, read again after the server moved one.
  const reloadCandidates = useCallback(async () => {
    const requested = pageId
    if (!requested) return
    const res = await getPageCandidates(Number(requested))
    if (routePageId.current === requested) setCandidates(res.candidates)
  }, [pageId])

  // Someone else's edit or hand-in may bring readings with it, as a second keyer's does (#234).
  usePageLiveFeed(page?.id, page?.job_revision ?? 0, page?.review, () => {
    void reloadPage()
    void reloadCandidates().catch(() => undefined)
  })

  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  const routeJobId = useRef(jobId)
  routeJobId.current = jobId

  // A runner job (re-detect) runs asynchronously; poll until it settles, then refresh
  // the page in place rather than making the user reload.
  const waitForJobThenReload = async () => {
    const originJob = jobId
    setRunningJob(true)
    try {
      for (;;) {
        await new Promise((r) => setTimeout(r, 2000))
        if (!mounted.current || routeJobId.current !== originJob) return
        const j = await getJob(originJob, { pages: false })
        if (!mounted.current || routeJobId.current !== originJob) return
        if (isBusy(j.status)) continue
        // A phase that died in the runner leaves the page as it found it - emptied, for
        // layout - so saying nothing reads as the run never having happened.
        if (j.status === 'error') setError(j.error ?? 'the run failed')
        break
      }
      if (mounted.current && routeJobId.current === originJob) await reloadPage()
    } catch (e) {
      if (mounted.current && routeJobId.current === originJob) fail(e)
    } finally {
      if (mounted.current && routeJobId.current === originJob) setRunningJob(false)
    }
  }

  const findLine = (id: number) => page?.elements.flatMap((e) => e.lines).find((l) => l.id === id)

  // Reshape/move keeps the existing OCR read and correction - a box tweak is usually
  // over the same characters; the element bbox is unchanged so re-detection is not triggered.
  // The new polygon is shown at once, so a second edit that lands before the reply (two
  // quick key presses) builds on this one instead of on the polygon it replaced.
  const commitLinePoly = (id: number, poly: Ring) => {
    const loaded = findLine(id)
    if (loaded) pushEdit(moveLine(editDeps(), loaded, poly))
  }

  // Two or more gathered shapes are worked on as one, by a frame around them all.
  const groupShapes = (): GroupShape[] => {
    if (mergeSet.size < 2) return []
    if (mergeKind.current === 'line') {
      return [...mergeSet].map((id) => findLine(id)).filter((l): l is Line => !!l)
        .map((l) => ({ kind: 'line', id: l.id, ring: l.polygon, upright: false }))
    }
    return [...mergeSet].map((id) => elementById.get(id)).filter((el): el is PageElement => !!el)
      .map((el) => (outlines && el.polygon
        ? { kind: 'element', id: el.id, ring: el.polygon, upright: false }
        : { kind: 'element', id: el.id, ring: boxRing(el.bbox), upright: true }))
  }
  // Lines turn, and so do outlines where the layout allows turned shapes; an upright box does not.
  const groupTurns = mergeKind.current === 'line' || outlines

  const commitGroup = (how: 'gmove' | 'gscale' | 'gturn', shapes: GroupShape[]) => {
    if (!page) return
    const verb = { gmove: 'Move', gscale: 'Scale', gturn: 'Turn' }[how]
    pushEdit(reshapeSetEdit(editDeps(), page, {
      elements: shapes.filter((s) => s.kind === 'element')
        .map((s) => (s.upright ? { id: s.id, bbox: frameOf([s.ring]) } : { id: s.id, polygon: s.ring })),
      lines: shapes.filter((s) => s.kind === 'line').map((s) => ({ id: s.id, polygon: s.ring })),
    }, `${verb} ${gathered(shapes.length, shapes[0].kind)}`))
  }

  const beginGroupDrag = (e: React.PointerEvent, pt: Pt, grab: { handle?: string; rotate?: boolean }) => {
    const origin = groupShapes()
    if (origin.length < 2) return
    const frame = frameOf(ringsOf(origin))
    if (grab.rotate) {
      const center: Pt = [(frame[0] + frame[2]) / 2, (frame[1] + frame[3]) / 2]
      beginDrag(e, { mode: 'gturn', center, from: angleAround(center, pt, aspect), turn: 0, origin, shapes: origin })
    } else if (grab.handle) beginDrag(e, { mode: 'gscale', handle: grab.handle, frame, origin, shapes: origin })
    else beginDrag(e, { mode: 'gmove', from: pt, origin, shapes: origin })
  }

  // The polygon pen's ring becomes whatever the pen draws: a line, or with a layout class
  // loaded in a polygon dataset, an element of that class.
  const commitRing = (ring: Ring) => (drawingLines ? commitLineCreate(ring) : commitOutlineCreate(ring))

  const commitOutlineCreate = (polygon: Ring) => {
    if (!page || tool !== 'draw') return
    const temp = temporaryId()
    pushEdit(drawBox(editDeps(), temp, penClass, kindOf(penClass), { polygon }))
    selectNewBox(temp)
  }

  const commitLineCreate = (poly: Ring) => {
    if (!page) return
    const temp = temporaryId()
    pushEdit(drawLine(editDeps(), temp, poly))
    setSelKind('line')
    setActiveLine(temp)
  }

  // A gathered set goes in one request, one step back for the lot, and the set is
  // cleared so nothing stays selected that no longer exists.
  const commitSetDelete = (kind: 'element' | 'line', ids: number[]) => {
    if (!page) return
    pushEdit(deleteRows(editDeps(), page, kind === 'line' ? { elements: [], lines: ids } : { elements: ids, lines: [] }))
    setMergeSet(new Set())
    if (kind === 'line') setActiveLine((cur) => (cur !== null && ids.includes(cur) ? null : cur))
    else setSelectedId((cur) => (cur !== null && ids.includes(cur) ? null : cur))
  }

  const commitLineDelete = (id: number) => {
    if (!page) return
    pushEdit(deleteRows(editDeps(), page, { elements: [], lines: [id] }))
    setActiveLine((cur) => (cur === id ? null : cur))
  }

  // A line is cut along the stroke itself, tilted or not. A layout box stays axis-aligned,
  // so the stroke's direction picks the axis and its middle the place.
  const commitCut = (from: Pt, to: Pt) => {
    if (selKind === 'line' && selectedLine) {
      pushEdit(splitLineEdit(editDeps(), selectedLine, [from, to], temporaryId()))
    } else if (selKind === 'element' && selected) {
      const upright = Math.abs(to[1] - from[1]) >= Math.abs((to[0] - from[0]) * aspect)
      const mid: Pt = [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2]
      pushEdit(splitBox(editDeps(), selected, upright ? { cut_x: mid[0] } : { cut_y: mid[1] }, temporaryId()))
    }
  }

  // The cut a click makes: straight across a line at that spot, down through a box.
  const cutAcross = (at: Pt): [Pt, Pt] =>
    selKind === 'line' && selectedLine ? acrossQuad(selectedLine.polygon, at, aspect) : [[at[0], 0], [at[0], 1]]

  const toggleCut = () => {
    setCutArmed((v) => !v)
    setCutPos(null)
  }

  // The merged one keeps the id of the first box in reading order, or of the topmost line.
  const commitMerge = (kind: 'element' | 'line', ids: number[]) => {
    if (ids.length < 2 || !page) return
    const edit = kind === 'line' ? mergeLinesEdit(editDeps(), page, ids) : mergeBoxes(editDeps(), page, ids)
    const merged = edit.apply(page, { id: (id) => edits.realId(id) })
    const kept = kind === 'line'
      ? ids.find((id) => merged.elements.some((el) => el.lines.some((l) => l.id === id)))
      : ids.find((id) => merged.elements.some((el) => el.id === id))
    pushEdit(edit)
    setMergeSet(new Set())
    // Left on, the next tap would gather that shape with the one just merged.
    setMultiToggle(false)
    if (kept === undefined) return
    if (kind === 'line') {
      setSelKind('line')
      setActiveLine(kept)
    } else {
      setSelKind('element')
      setSelectedId(kept)
    }
  }

  const toggleLayoutChecked = () => {
    if (!page || !canCheck) return
    const next = !page.layout_checked
    pushEdit(setPageFlag(editDeps(), page, 'layout_checked', next))
    setJob((j) =>
      j ? { ...j, pages: j.pages.map((x) => (x.id === page.id ? { ...x, layout_checked: next } : x)) } : j,
    )
  }

  // Dataset-wide marking, not one of the page's edits: shown at once, put back if refused.
  const toggleTestPage = async () => {
    if (!page || !canWork) return
    const next = !page.is_test
    setPage((p) => (p ? { ...p, is_test: next } : p))
    try {
      await markTestPages(jobId, [page.id], next)
    } catch (e) {
      setPage((p) => (p ? { ...p, is_test: !next } : p))
      fail(e)
    }
  }

  const toggleLinesChecked = () => {
    if (!page || !canCheck) return
    pushEdit(setPageFlag(editDeps(), page, 'lines_checked', !page.lines_checked))
  }

  const toggleFitBoxes = () => {
    if (page) pushEdit(setPageFlag(editDeps(), page, 'fit_boxes', !page.fit_boxes))
  }

  // A gathered set and a class make a box of that class drawn tightly around the set, in
  // the class's pen shape; the server files the lines by where they lie.
  const commitWrap = (className: string, kind: 'element' | 'line', ids: number[]) => {
    if (!page) return
    const rings = kind === 'line'
      ? ids.map((id) => findLine(id)?.polygon).filter((r): r is Ring => !!r)
      : page.elements.filter((el) => ids.includes(el.id)).map((el) => el.polygon ?? boxRing(el.bbox))
    if (!rings.length) return
    const shape = penShapeOf(className)
    const ring = wrapped(rings, shape, aspect)
    const temp = temporaryId()
    pushEdit(drawBox(editDeps(), temp, className, kindOf(className),
      shape === 'box' ? { bbox: [ring[0][0], ring[0][1], ring[2][0], ring[2][1]] } : { polygon: ring }))
    setMergeSet(new Set())
    selectNewBox(temp)
  }

  // A class loads the pen for the next stroke, or boxes what is selected: a gathered set, or
  // with the Select tool a single line. The selected box is reclassed from its own control.
  // Null is the Select tool.
  const boxesLine = editing && tool === 'select' && selKind === 'line' && activeLine !== null
  const pickClass = (className: string | null) => {
    if (className !== null && className !== LINE_CLASS && editing && mergeSet.size) {
      commitWrap(className, mergeKind.current, [...mergeSet])
      return
    }
    if (className !== null && className !== LINE_CLASS && boxesLine) {
      commitWrap(className, 'line', [activeLine!])
      return
    }
    if (className === null) {
      setTool('select')
      return
    }
    setTool('draw')
    setPen(className)
    setPenClass(className)
  }

  // Choosing a shape is also choosing the Line pen: it is the only thing the shape is for.
  const pickLinePen = (shape: LinePenShape) => {
    setLinePen(shape)
    setLinePenShape(shape)
    if (penClass !== LINE_CLASS || tool !== 'draw') pickClass(LINE_CLASS)
  }

  // Choosing a layout pen's shape is also choosing that pen, as with the Line pen.
  const pickElementPen = (className: string, shape: ElementShape) => {
    setPenShapes((prev) => {
      const next = { ...prev, [className]: shape }
      setElementPenShapes(next)
      return next
    })
    if (penClass !== className || tool !== 'draw') pickClass(className)
  }

  const saveHidden = (next: Set<string>, nextByGroup: Set<string>) => {
    setHidden(next)
    setHiddenClasses(next)
    setHiddenByGroup(nextByGroup)
    setGroupHiddenClasses(nextByGroup)
  }

  const toggleHidden = (name: string) => {
    const next = new Set(hidden)
    if (next.has(name)) next.delete(name)
    else next.add(name)
    // Its own eye has spoken, so the class no longer follows its category.
    const byGroup = new Set(hiddenByGroup)
    byGroup.delete(name)
    saveHidden(next, byGroup)
  }

  // Edit mode's Layout button speaks for every layout class's eye at once: the dataset's
  // classes, and any other class a box on this page carries.
  const layoutClassNames = useMemo(
    () => [...new Set([...layoutClasses, ...(page?.elements.map((e) => e.class_name) ?? [])])]
      .filter((c) => c !== LINE_CLASS),
    [layoutClasses, page])
  const layoutShown = layoutClassNames.some((c) => !hidden.has(c))

  // Several classes as one: hidden while any of them is shown. Showing them again leaves
  // hidden what its own eye had hidden before - unless that is all of them, when the click
  // would otherwise do nothing.
  const toggleClasses = (names: readonly string[]) => {
    const next = new Set(hidden)
    const byGroup = new Set(hiddenByGroup)
    const shown = names.filter((c) => !hidden.has(c))
    if (shown.length > 0) {
      for (const c of shown) {
        next.add(c)
        byGroup.add(c)
      }
    } else {
      const followed = names.filter((c) => byGroup.has(c))
      for (const c of followed.length > 0 ? followed : names) {
        next.delete(c)
        byGroup.delete(c)
      }
    }
    saveHidden(next, byGroup)
  }

  const toggleHiddenElement = (id: number) => {
    setHiddenEls((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  // Picking a region in the list selects it on the scan and scrolls it into view,
  // which is the whole point of the list on a page taller than the viewport.
  const selectRegion = (id: number) => {
    const el = regionElements.find((e) => e.id === id)
    if (!el) return
    if (hiddenEls.has(id)) toggleHiddenElement(id)
    setSelKind('element')
    setSelectedId(id)
    centerOn((el.bbox[0] + el.bbox[2]) / 2, (el.bbox[1] + el.bbox[3]) / 2)
  }

  useEffect(() => setOcrFrac(ocrFrac), [ocrFrac])
  useEffect(() => setReadingsFrac(readingsFrac), [readingsFrac])
  useEffect(() => setKeyboardSize(kbSize), [kbSize])
  useEffect(() => setKeyboardPlace(kbPlace), [kbPlace])
  useEffect(() => setLoupeHeight(loupeH), [loupeH])

  useEffect(() => {
    setLineDraft(null)
    setBoxDraft(null)
    setPolyDraft(null)
    setDrawCursor(null)
  }, [penClass, linePenShape, elementPenShape, editing, pageId])

  // What the last sweep did is worth reading right after it, not once the tool has moved on.
  useEffect(() => setErasedNotice(null), [tool, pageId])

  // Drag the divider between the scan and the OCR panel; a fraction of the visible
  // width, so it stays put under zoom and the pane widths follow.
  const beginDivider = (e: React.PointerEvent) => {
    e.preventDefault()
    const rect = contentRef.current?.getBoundingClientRect()
    if (!rect) return
    dividerDrag.begin(e, {
      onMove: (ev) => setOcrFracState(clampOcrFrac(1 - (ev.clientX - rect.left) / rect.width)),
      onEnd: () => undefined,
    })
  }

  // Drag the divider between the readings that matched nothing and the lines. A fraction
  // of the panel's height, so both keep their share as the window changes.
  const beginReadingsDivider = (e: React.PointerEvent) => {
    e.preventDefault()
    const rect = listRef.current?.getBoundingClientRect()
    if (!rect) return
    dividerDrag.begin(e, {
      onMove: (ev) =>
        setReadingsFracState(clampReadingsFrac((ev.clientY - rect.top) / rect.height)),
      onEnd: () => undefined,
    })
  }

  // Drag the bar under the loupe. It sits below the crop, so pulling it down is the crop
  // growing - the same direction the pointer moves.
  const beginLoupeResize = (e: React.PointerEvent) => {
    e.preventDefault()
    const from = { y: e.clientY, height: loupeH }
    dividerDrag.begin(e, {
      onMove: (ev) => setLoupeH(clampLoupeHeight(from.height + (ev.clientY - from.y))),
      onEnd: () => undefined,
    })
  }

  // Drag the keyboard's corner. Sideways is how much of the window it spans - it is
  // centred, so an edge moving out widens it from both sides at once - and up or down is
  // the size of the keys, which is what shortens it once it already spans the width.
  const beginKeyboardResize = (e: React.PointerEvent) => {
    e.preventDefault()
    const from = { x: e.clientX, y: e.clientY, ...kbSize }
    kbResizeDrag.begin(e, {
      onMove: (ev) => setKbSize(clampKeyboardSize({
        span: from.span + ((from.x - ev.clientX) * 2) / (kbRef.current?.parentElement?.clientWidth ?? window.innerWidth),
        key: from.key + (from.y - ev.clientY) / 5,
      })),
      onEnd: () => undefined,
    })
  }

  // Drag the keyboard by its handle. It is placed by its centre, so resizing it afterwards
  // still grows it from both sides. Let go near the bottom edge, it docks above the footer
  // again - as the Dock button and a double-click on the handle do.
  const beginKeyboardMove = (e: React.PointerEvent) => {
    e.preventDefault()
    const board = kbRef.current?.getBoundingClientRect()
    const area = kbRef.current?.parentElement?.getBoundingClientRect()
    if (!board || !area) return
    const from = {
      x: e.clientX, y: e.clientY,
      cx: board.left + board.width / 2 - area.left, cy: board.top + board.height / 2 - area.top,
    }
    const fraction = (v: number, of: number) => Math.min(1, Math.max(0, v / of))
    let snap = false
    kbMoveDrag.begin(e, {
      onMove: (ev) => {
        const cy = from.cy + ev.clientY - from.y
        snap = area.height - (cy + board.height / 2) < KEYBOARD_SNAP_PX
        setKbSnap(snap)
        setKbPlace({ x: fraction(from.cx + ev.clientX - from.x, area.width), y: fraction(cy, area.height) })
      },
      onEnd: () => {
        setKbSnap(false)
        if (snap) setKbPlace(null)
      },
    })
  }

  // Collapse the OCR panel for a near-full-width scan, or restore the last split.
  const toggleEnlarge = () =>
    setOcrFracState((f) => {
      if (f > 0.03) {
        lastFrac.current = f
        return 0
      }
      return lastFrac.current || 0.5
    })

  // Recomputed every move, never cached: plain-wheel scroll, scrollIntoView and
  // the rendition swap at zoom > 1 all move the box mid-drag.
  // Asked of the surface rather than measured off the overlay's box: once the view is
  // turned, the rectangle around the box is not the box, and every click would land
  // somewhere else on the page.
  const toNorm = (e: { clientX: number; clientY: number }): Pt | null => {
    const at = toPage(e.clientX, e.clientY)
    return at ? [clamp01(at[0]), clamp01(at[1])] : null
  }

  const screenDistance = (p: Pt, q: Pt) => pageDistance(p, q)

  // Rigid line edits need true angles, which normalized page coordinates do not have.
  const aspect = page ? page.width / page.height : 1

  const nextDrag = (d: Drag, [x, y]: Pt, mods: Modifiers): Drag => {
    if (d.mode === 'move') return { ...d, bbox: moveBbox(d.origin, x - d.from[0], y - d.from[1]) }
    if (d.mode === 'resize') return { ...d, bbox: resizeBbox(d.bbox, d.corner, x, y) }
    // Below Polygons an element keeps its corners square, whatever the modifier.
    const free = mods.ctrl && (d.mode === 'lvertex' || d.mode === 'ledge') && (d.of === 'line' || shapeLevel === 'polygon')
    if (d.mode === 'lvertex') {
      const rigid = !free && d.origin.length === 4
      const poly: Ring = rigid
        ? resizeQuadCorner(d.origin, d.vi, [x, y], aspect)
        : d.origin.map((p, i): Pt => (i === d.vi ? [x, y] : p))
      return { ...d, poly }
    }
    if (d.mode === 'ledge') {
      const poly = free
        ? moveEdgeFree(d.origin, d.ei, x - d.from[0], y - d.from[1])
        : moveEdge(d.origin, d.ei, x - d.from[0], y - d.from[1], aspect)
      return { ...d, poly }
    }
    if (d.mode === 'lmove') return { ...d, poly: movePoly(d.origin, x - d.from[0], y - d.from[1]) }
    if (d.mode === 'lrotate') {
      let turn = angleAround(d.center, [x, y], aspect) - d.from
      if (mods.shift) {
        // Snap the line's resulting angle, not the turn: Shift is how a slanted line is
        // levelled to exactly zero.
        const base = quadAngle(d.origin, aspect)
        turn = Math.round((base + turn) / TURN_SNAP_DEG) * TURN_SNAP_DEG - base
      }
      return { ...d, poly: rotatePoly(d.origin, d.center, turn, aspect) }
    }
    if (d.mode === 'gmove') {
      return { ...d, shapes: reshapedGroup(d.origin, moveRings(ringsOf(d.origin), x - d.from[0], y - d.from[1])) }
    }
    if (d.mode === 'gscale') {
      const to = scaledFrame(d.frame, d.handle, [x, y], mods.shift)
      // Stretched one way only, a turned box leans; where the layout allows turned boxes
      // but not polygons it is wrapped in the tightest turned box again.
      const rings = fitRings(ringsOf(d.origin), d.frame, to).map((ring, i) =>
        d.origin[i].kind === 'line' || withinLevel(elementShape(ring, aspect), shapeLevel)
          ? ring : reshaped(ring, shapeLevel, aspect))
      return bigEnough(to) && rings.every(polyBigEnough) ? { ...d, shapes: reshapedGroup(d.origin, rings) } : d
    }
    if (d.mode === 'gturn') {
      const free = angleAround(d.center, [x, y], aspect) - d.from
      const turn = mods.shift ? Math.round(free / TURN_SNAP_DEG) * TURN_SNAP_DEG : free
      const rings = turnRings(ringsOf(d.origin), d.center, turn, aspect)
      return rings ? { ...d, turn, shapes: reshapedGroup(d.origin, rings, true) } : d
    }
    if (d.mode === 'lside' || d.mode === 'cut' || d.mode === 'lasso') return { ...d, to: [x, y] }
    return { ...d, bbox: orderBbox(d.from[0], d.from[1], x, y) }
  }

  const beginDrag = (e: React.PointerEvent, init: Drag) => {
    dragRef.current = init
    setDragView(init)
    let last: Pt | null = null
    const apply = (pt: Pt, mods: Modifiers) => {
      if (!dragRef.current) return
      const next = nextDrag(dragRef.current, pt, mods)
      dragRef.current = next
      setDragView(next)
    }
    const onModifierKey = (ev: KeyboardEvent) => {
      if (last && MODIFIER_KEYS.has(ev.key)) apply(last, mergeModifiers(ev, touchModsRef.current))
    }
    window.addEventListener('keydown', onModifierKey)
    window.addEventListener('keyup', onModifierKey)
    const stop = () => {
      window.removeEventListener('keydown', onModifierKey)
      window.removeEventListener('keyup', onModifierKey)
      const d = dragRef.current
      dragRef.current = null
      setDragView(null)
      return d
    }
    const commit = () => {
      const d = stop()
      if (!d) return
      const polyChanged = (a: Ring, b: Ring) => a.some((p, i) => p[0] !== b[i][0] || p[1] !== b[i][1])
      const commitOutline = (of: Outlined, id: number, poly: Ring) =>
        of === 'element' ? commitElementPoly(id, poly) : commitLinePoly(id, poly)
      if (d.mode === 'lvertex' || d.mode === 'ledge' || d.mode === 'lrotate') {
        if (polyChanged(d.poly, d.origin)) commitOutline(d.of, d.id, d.poly)
        // A side of a polygon that is pressed and not dragged gains a corner. Not on a
        // four-corner line, where that handle is the grow control and a fifth corner
        // would be a surprise - the Polygon button is how a box becomes a polygon. An
        // element's outline gains one on any side: it has no grow control to keep.
        else if (d.mode === 'ledge' && (d.origin.length > 4 || (d.of === 'element' && shapeLevel === 'polygon'))) {
          commitOutline(d.of, d.id, splitSide(d.origin, d.ei))
        }
        // Otherwise the handle was clicked, not dragged - and a selected line's handles
        // cover the line itself, so this is where a second click on the same spot lands.
        // Stepping outward is what clicking the selected thing again has always meant;
        // without it the cycle dies on whatever was selected first. Not `selectAt`: the
        // handle sits a few pixels off the click that selected the line, which would
        // read as a new spot and start the stack over.
        else stepStack(1)
        return
      }
      if (d.mode === 'gmove' || d.mode === 'gscale' || d.mode === 'gturn') {
        if (d.shapes.some((s, i) => polyChanged(s.ring, d.origin[i].ring))) commitGroup(d.mode, d.shapes)
        // A press inside the frame that never moved is a click, as it was before there was
        // a frame: the set lets go, and what is under the pointer is selected.
        else if (d.mode === 'gmove') {
          setMergeSet(new Set())
          selectAt(d.from)
        }
        return
      }
      if (d.mode === 'lside') {
        // A press that stayed put is the pen's first click, so the other end of the side
        // is still to come; a drag laid the whole side down. The height comes next.
        const dragged = screenDistance(d.from, d.to) >= CLICK_SLOP_PX
        setLineDraft({ a: d.from, b: dragged ? d.to : null })
        setDrawCursor(d.to)
        return
      }
      if (d.mode === 'lasso') {
        if (screenDistance(d.from, d.to) < CLICK_SLOP_PX) {
          const hit = combinedStack(d.from)[0]
          if (hit) toggleMerge(hit.kind, hit.id, hit.kind === selKind ? curSelId() : null)
          else if (!d.adds) letGo()
        } else {
          selectWithin(orderBbox(d.from[0], d.from[1], d.to[0], d.to[1]))
        }
        return
      }
      if (d.mode === 'cut') {
        setCutArmed(false)
        setCutPos(null)
        const [from, to] = screenDistance(d.from, d.to) < CLICK_SLOP_PX ? cutAcross(d.from) : [d.from, d.to]
        commitCut(from, to)
        return
      }
      if (d.mode === 'lmove') {
        // A press that never moved is a click: cycle selection instead.
        if (d.poly.every((p, i) => p[0] === d.origin[i][0] && p[1] === d.origin[i][1])) {
          selectAt(d.from)
          return
        }
        commitOutline(d.of, d.id, d.poly)
        return
      }
      // Pressing on the selected box arms a move; if it never moved the user was
      // clicking, so cycle outward instead of committing an identical bbox.
      if (d.mode === 'move' && d.bbox.every((v, i) => v === d.origin[i])) {
        selectAt(d.from)
        return
      }
      if (d.mode === 'new' && !bigEnough(d.bbox)) {
        setBoxDraft(d.from)
        setDrawCursor(d.from)
        return
      }
      if (!bigEnough(d.bbox)) return
      if (d.mode === 'new') commitCreate(d.bbox)
      else {
        const el = selectable.find((x) => x.id === d.id)
        if (el) commitBbox(d.id, d.bbox)
      }
    }
    drag.begin(e, {
      onMove: (ev) => {
        const pt = toNorm(ev)
        if (!pt) return
        last = pt
        apply(pt, mergeModifiers(ev, touchModsRef.current))
      },
      onEnd: commit,
      onCancel: stop,
    })
  }

  // One containment stack over boxes AND lines at a point, innermost (smallest area)
  // first - so a click on text cycles line, then Paragraph, Column, Table.
  type Hit = { kind: 'element' | 'line'; id: number }
  const combinedStack = ([x, y]: [number, number]): Hit[] => {
    const area = (b: number[]) => (b[2] - b[0]) * (b[3] - b[1])
    const els = containingStack(visibleElements, x, y, outlines).map((e) => ({ kind: 'element' as const, id: e.id, a: area(e.bbox) }))
    // Overlapping lines keep the order linesAt gives them, whichever of them is larger.
    let least = 0
    const lns = linesAt(visibleLines, [x, y], aspect).map((l) => {
      least = Math.max(least, area(lineBox(l)!))
      return { kind: 'line' as const, id: l.id, a: least }
    })
    return [...els, ...lns].sort((p, q) => p.a - q.a).map(({ kind, id }) => ({ kind, id }))
  }

  const applySel = (hit: Hit) => {
    setSelKind(hit.kind)
    if (hit.kind === 'element') {
      setSelectedId(hit.id)
      setActiveLine(null)
    } else {
      setActiveLine(hit.id)
      // Surface the line's row and its OCR text in the side panel by selecting its parent.
      setSelectedId(lineParent.get(hit.id)?.id ?? null)
      rowRefs.current.get(hit.id)?.scrollIntoView({ block: 'nearest' })
    }
  }

  // Picking a line in the region list selects it on the scan, as picking its region does.
  const selectLine = (id: number) => {
    const parent = lineParent.get(id)
    const line = parent?.lines.find((l) => l.id === id)
    if (!parent || !line) return
    if (hiddenEls.has(parent.id)) toggleHiddenElement(parent.id)
    applySel({ kind: 'line', id })
    centerOn(...polyCenter(line.polygon))
  }

  // With the Line pen only lines are picked: its clicks land inside layout boxes by
  // nature, and every one of them would otherwise select the box instead of drawing.
  const selectAt = ([x, y]: Pt, linesOnly = false) => {
    const all = combinedStack([x, y])
    const stack = linesOnly ? all.filter((h) => h.kind === 'line') : all
    if (stack.length === 0) return false
    const c = clickCycle.current
    // In screen pixels, like every other click in this file: a hundredth of the page is
    // a few of them at the fitted width but tens of them under a zoom, which turned a
    // click plainly somewhere else into another step through the last one's stack.
    const sameSpot = screenDistance([x, y], [c.x, c.y]) < CLICK_SLOP_PX
    const index = sameSpot ? (c.index + 1) % stack.length : 0
    clickCycle.current = { x, y, index }
    applySel(stack[index])
    return true
  }

  // Keyboard equivalent of the click cycle. Anchored to the last click point rather
  // than the selection's centre: a page-wide Table centres on the gutter between its
  // columns, where none of its children sit, which would collapse the stack.
  const stepStack = (outward: number) => {
    const cur = curSelId()
    if (cur === null) return
    const c = clickCycle.current
    const stack = c.x >= 0 && combinedStack([c.x, c.y]).some((h) => h.id === cur && h.kind === selKind)
      ? combinedStack([c.x, c.y])
      : (() => {
          const b = selKind === 'element' ? selected?.bbox : lineBox(selectedLine)
          return b ? combinedStack([(b[0] + b[2]) / 2, (b[1] + b[3]) / 2]) : []
        })()
    const at = stack.findIndex((h) => h.id === cur && h.kind === selKind)
    if (at === -1 || stack.length < 2) return
    const next = (at + outward + stack.length) % stack.length
    // The click cycle and this share one cursor, or a click after a step would carry on
    // from where the clicking left off and hand back what is already selected.
    if (c.x >= 0) clickCycle.current = { x: c.x, y: c.y, index: next }
    applySel(stack[next])
  }

  const selectedLine = useMemo(
    () => (activeLine === null ? null : (pageLines.find((l) => l.id === activeLine) ?? null)),
    [activeLine, pageLines],
  )
  // The one item the unified editor is acting on.
  const curSelId = () => (selKind === 'element' ? selectedId : activeLine)
  const curEl = selKind === 'element' ? selected : null
  const curLine = selKind === 'line' ? selectedLine : null
  // A selected element reshaped by its outline rather than its box, in a polygon dataset.
  const curOutlined = outlines && curEl?.polygon ? curEl : null
  // In box-edit mode the loupe follows the selection, otherwise the focused line -
  // except while text is being edited, which focusLine already pins.
  const loupeLine = editing && editingId === null ? curLine : focusLine

  // Shift-click builds a homogeneous merge set (all boxes or all lines). Starting a
  // fresh set seeds it with the current single selection, so the item clicked first
  // (without Shift) is part of the merge too.
  const toggleMerge = (kind: 'element' | 'line', id: number, seed: number | null = null) => {
    setMergeSet((prev) => {
      const fresh = mergeKind.current !== kind || prev.size === 0
      const next = fresh ? new Set<number>() : new Set(prev)
      mergeKind.current = kind
      if (fresh && seed !== null && seed !== id) next.add(seed)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  // Everything the lasso caught: only what is on screen, so a hidden class cannot be
  // swept up and deleted unseen. The set stays homogeneous - the kind already being
  // worked on wins, and the other is taken only when that kind caught nothing.
  // A line runs across its whole column, so touching it is enough; a box has to be fully
  // inside, or a drag over a few lines would take the box around them.
  const caughtBy = (box: Bbox) => {
    const [x0, y0, x1, y1] = box
    const els = visibleElements.filter(
      ({ bbox }) => bbox[0] >= x0 && bbox[1] >= y0 && bbox[2] <= x1 && bbox[3] <= y1).map((el) => el.id)
    const lns = visibleLines.filter((l) => ringTouchesBox(l.polygon, box)).map((l) => l.id)
    const [kind, ids] = selKind === 'line'
      ? (lns.length ? ['line', lns] as const : ['element', els] as const)
      : (els.length ? ['element', els] as const : ['line', lns] as const)
    return { kind, ids }
  }

  const selectWithin = (box: Bbox) => {
    const { kind, ids } = caughtBy(box)
    mergeKind.current = kind
    setMergeSet(new Set(ids))
  }

  const letGo = () => {
    setSelectedId(null)
    setActiveLine(null)
    setStage((s) => (s === 'element' ? 'page' : s))
  }

  const dropDraft = () => {
    setLineDraft(null)
    setBoxDraft(null)
    setPolyDraft(null)
    setDrawCursor(null)
  }

  // A shape's later points are taken where the press lets go, not where it lands: a pen
  // has no hover, so holding it down is the only way to see the shape before it is made.
  const beginDraftStroke = (e: React.PointerEvent, pt: Pt, place: (at: Pt) => void) => {
    let at = pt
    setDrawCursor(pt)
    drag.begin(e, {
      onMove: (ev) => {
        at = toNorm(ev) ?? at
        setDrawCursor(at)
      },
      onEnd: () => place(at),
    })
  }

  // The Line pen's later points: the second fixes the side, the third the height. One that
  // gives it no height leaves the side waiting for the next.
  const advanceLineDraft = (draft: LineDraft, pt: Pt) => {
    if (!draft.b) {
      if (screenDistance(draft.a, pt) >= CLICK_SLOP_PX) setLineDraft({ a: draft.a, b: pt })
      return
    }
    const quad = angledQuad(draft.a, draft.b, pt, aspect)
    if (!quad || screenDistance(quad[0], quad[3]) < LEAST_HEIGHT_PX || !polyBigEnough(quad)) return
    dropDraft()
    if (drawingLines) commitLineCreate(quad)
    else commitOutlineCreate(quad)
  }

  // Clicking the first corner again closes the polygon; anywhere else adds a corner. A
  // triangle is the least that encloses anything, and the server refuses less.
  const advancePolyDraft = (pt: Pt) => {
    if (!polyDraft) return
    if (polyDraft.length >= 3 && screenDistance(polyDraft[0], pt) <= CLOSE_SLOP_PX) {
      setPolyDraft(null)
      setDrawCursor(null)
      if (polyBigEnough(polyDraft)) commitRing(polyDraft)
      return
    }
    setPolyDraft([...polyDraft, pt])
  }

  // Enter, a right-click or a double-click finish the polygon where it stands, as they do
  // on a tile. A double-click has already put its two clicks down as corners on one spot,
  // so the second of those goes.
  const finishPolyDraft = (afterDoubleClick = false) => {
    if (!polyDraft) return
    const doubled = afterDoubleClick && polyDraft.length >= 2
      && screenDistance(polyDraft[polyDraft.length - 1], polyDraft[polyDraft.length - 2]) <= CLICK_SLOP_PX
    const pts = doubled ? polyDraft.slice(0, -1) : polyDraft
    setPolyDraft(null)
    setDrawCursor(null)
    if (pts.length >= 3 && polyBigEnough(pts)) commitRing(pts)
  }

  // The polygon pen's press: let go where it went down and it places one corner, the way
  // it always has; held and moved it traces the line freehand, as the pen does on a tile.
  // Only the points that bend the line are kept, so a slow hand does not leave hundreds.
  const beginPolyStroke = (e: React.PointerEvent, pt: Pt) => {
    const base = polyDraft
    const pressed = { x: e.clientX, y: e.clientY }
    let run: Ring | null = null
    drag.begin(e, {
      onMove: (ev) => {
        let latest: Pt | null = null
        for (const sample of coalescedPointers(ev)) {
          const at = toNorm(sample)
          if (!at) continue
          if (!run) {
            if (Math.hypot(sample.clientX - pressed.x, sample.clientY - pressed.y) < CLICK_SLOP_PX) continue
            run = [pt]
            setStrokeFrom(base?.length ?? 0)
          }
          if (screenDistance(run[run.length - 1], at) < FREEHAND_STEP_PX) continue
          run.push(at)
          latest = at
        }
        if (run && latest) {
          setPolyDraft([...(base ?? []), ...run])
          setDrawCursor(latest)
        }
      },
      onEnd: () => {
        setStrokeFrom(null)
        if (!run) {
          // Never moved: one corner, or the click on the first that closes the line.
          if (base) advancePolyDraft(pt)
          else {
            setPolyDraft([pt])
            setDrawCursor(pt)
          }
          return
        }
        const scale = scaleRef.current || 1
        const kept = page
          ? simplifyPolyline(run, FREEHAND_TOLERANCE_PX / scale, page.width, page.height)
          : run
        const pts = [...(base ?? []), ...kept]
        // Brought back to where it began, letting go is the close - the same gesture that
        // ends a stroke on a tile, and what the first corner has been offering all along.
        if (pts.length > 3 && screenDistance(pts[0], pts[pts.length - 1]) <= CLOSE_SLOP_PX) {
          setPolyDraft(null)
          setDrawCursor(null)
          const ring = pts.slice(0, -1)
          if (polyBigEnough(ring)) commitRing(ring)
          return
        }
        setPolyDraft(pts)
      },
      onCancel: () => {
        setStrokeFrom(null)
        setPolyDraft(base)
      },
    })
  }

  // The box pen's second click. A press that never moved armed the first corner, so the
  // next click anywhere finishes the box - the same two-click pen the Line class has.
  const finishBoxDraft = (pt: Pt) => {
    if (!boxDraft) return
    const bbox = orderBbox(boxDraft[0], boxDraft[1], pt[0], pt[1])
    if (!bigEnough(bbox)) return
    dropDraft()
    commitCreate(bbox)
  }

  // A line is either a turned box - four corners that stay square to each other - or a
  // free polygon that can follow a baseline. Which one it is, is its number of corners,
  // so switching is a real edit and undoes like one.
  // --- eraser brush ---------------------------------------------------------

  // How big the scan is drawn, in screen pixels: what a brush radius in pixels means for
  // geometry kept in page coordinates.
  const drawnSize = (): [number, number] => {
    const scale = scaleRef.current || 1
    return page ? [page.width * scale, page.height * scale] : [1, 1]
  }

  // Somebody has read a line once a person checked it or typed into it. A correction the
  // models or an alignment filled in is nobody's reading, and goes like any detection. A
  // plain sweep steps over what a person read; Shift takes it too.
  const readByAPerson = (line: Line) =>
    line.checked || (line.corrected_text !== null && !isMachineAuthor(line.corrected_by))

  // One brush pass: sweep the corners along the segment a-b off every drawn line the brush
  // can reach. Displayed via eraseOverlay on top of EditQueue so neither queued edits nor
  // failed saves corrupt basePage.
  const applyBrush = (stroke: EraseStroke, a: Pt, b: Pt, takeChecked: boolean) => {
    const [w, h] = drawnSize()
    let changed = false
    for (const [id, line] of stroke.lines) {
      if (stroke.deletedIds.has(id) || !drawnLineIds.has(id)) continue
      const currentPoly = stroke.after.get(id) ?? line.polygon
      const res = eraseFromGeom({ points: currentPoly, holes: [] }, a, b, brushPx, w, h, 3)
      if (!res.changed) continue
      // Somebody has read this one. It is left standing and counted, unless the sweep
      // was made with Shift, which says to take it too.
      if (!takeChecked && readByAPerson(line)) {
        stroke.spared.add(id)
        continue
      }
      changed = true
      stroke.touched.add(id)
      if (res.geom === null) {
        stroke.deletedIds.add(id)
        stroke.after.delete(id)
        continue
      }
      stroke.after.set(id, res.geom.points)
    }
    if (changed) {
      setEraseOverlay({ updated: new Map(stroke.after), deleted: new Set(stroke.deletedIds) })
    }
  }

  const persistStroke = async (stroke: EraseStroke) => {
    const originPageId = routePageId.current
    const kept = stroke.spared.size
    if (stroke.touched.size === 0) {
      setEraseOverlay(null)
      if (routePageId.current === originPageId) {
        setErasedNotice(kept
          ? { text: `${kept} checked ${kept === 1 ? 'line' : 'lines'} left alone - Shift takes those too`, tone: 'info' }
          : null)
      }
      return
    }
    const spans: EditSpan[] = []
    let gone = 0
    let changedSince = 0
    try {
      for (const id of stroke.touched) {
        const snapshot = stroke.lines.get(id)
        if (!snapshot) continue
        try {
          const realId = await edits.whenReal(id)
          const target = { ...snapshot, id: realId }
          if (stroke.deletedIds.has(id)) {
            // Soft, so one undo brings it back.
            spans.push((await guardedSave('line', target, (revision) => deleteLine(realId, revision))).span)
            gone += 1
            continue
          }
          const poly = stroke.after.get(id)
          if (!poly) continue
          const line = await guardedSave('line', target, (revision) => patchLinePolygon(realId, poly, revision))
          if (routePageId.current === originPageId) applyLine(line)
          spans.push(line.span)
        } catch (e) {
          if (!conflictOf(e)) throw e
          changedSince += 1
        }
      }
      if (routePageId.current !== originPageId) return
      // One span for the whole sweep: it undoes in a single step.
      if (spans.length) recordEdit(spanOf(...spans))
      const reshaped = stroke.touched.size - gone - changedSince
      setErasedNotice({
        text: [gone ? `${gone} ${gone === 1 ? 'line' : 'lines'} erased` : reshaped ? `${reshaped} reshaped` : null,
               kept ? `${kept} checked left alone` : null,
               changedSince ? `${changedSince} changed since ${changedSince === 1 ? 'it was' : 'they were'} loaded - left alone` : null,
        ].filter(Boolean).join(' · '),
        tone: 'info',
      })
      if (gone || changedSince) await reloadPage()
    } catch (e) {
      if (routePageId.current === originPageId) fail(e)
    } finally {
      if (routePageId.current === originPageId) setEraseOverlay(null)
    }
  }

  const beginEraseStroke = (e: React.PointerEvent, pt: Pt) => {
    const lines = new Map<number, Line>()
    for (const el of page?.elements ?? []) {
      for (const line of el.lines) lines.set(line.id, line)
    }
    const stroke: EraseStroke = {
      touched: new Set(), after: new Map(), deletedIds: new Set(), spared: new Set(), lines, last: pt,
    }
    const takeChecked = e.shiftKey || eraseCheckedToggle
    setErasedNotice(null)
    applyBrush(stroke, pt, pt, takeChecked)
    drag.begin(e, {
      onMove: (ev) => {
        for (const sample of coalescedPointers(ev)) {
          const at = toNorm(sample)
          if (!at) continue
          setBrushAt(at)
          applyBrush(stroke, stroke.last, at, takeChecked)
          stroke.last = at
        }
      },
      onEnd: () => void persistStroke(stroke),
      onCancel: (dropped) => (dropped ? setEraseOverlay(null) : void persistStroke(stroke)),
    })
  }

  // A press on the pane beside the scan - the gutter once the view is zoomed out - starts
  // an eraser stroke like a press on the scan would: toNorm puts it on the nearest edge,
  // so a sweep in from the margin takes the corners on it. Fingers pan/pinch the pane,
  // while active stylus/mouse strokes reject accidental palm touches.
  const onOverlayPanePointerDown = (e: React.PointerEvent<HTMLElement>) => {
    if (drag.isDragging() && e.pointerType === 'touch') {
      e.preventDefault()
      e.stopPropagation()
      return
    }
    const erasing = editing && (tool === 'erase' || isPenEraser(e)) && isDrawPointer(e, handTool, fingerDraws)
    const pt = erasing ? toNorm(e) : null
    if (!pt) {
      onPanStart(e)
      return
    }
    e.preventDefault()
    beginEraseStroke(e, pt)
  }

  const reshapeLine = (poly: Ring) => {
    if (curLine) commitLinePoly(curLine.id, poly)
    else if (curOutlined) commitElementPoly(curOutlined.id, poly)
  }

  const turnSelectedLine = (degrees: number) => {
    if (!curLine) return
    const poly = curLine.polygon
    commitLinePoly(curLine.id, rotatePoly(poly, polyCenter(poly), degrees, aspect))
  }

  // One pointerdown handler for the whole editor. `target` describes what was grabbed:
  // an element box handle/body, or a line vertex/edge/rotate handle/body.
  const onEditPointerDown = (
    e: React.PointerEvent,
    target?: { kind: 'element'; id: number; corner?: string; bbox: Bbox }
            | { kind: 'line'; of?: Outlined; id: number; vi?: number; ei?: number; rotate?: boolean; poly: Ring }
            | { kind: 'group'; handle?: string; rotate?: boolean },
  ) => {
    // Active palm rejection: while a stylus or mouse stroke is in progress, ignore stray
    // finger/palm touches so they never steal pan mid-stroke.
    if (drag.isDragging() && e.pointerType === 'touch') {
      e.preventDefault()
      e.stopPropagation()
      return
    }
    // Fingers/touch, Alt-drag, middle-drag and the hand tool all pan: left alone, the press
    // reaches the pane underneath, which handles pan and pinch-zoom.
    if (!isDrawPointer(e, handTool, fingerDraws)) return
    e.preventDefault()
    e.stopPropagation()
    const pt = toNorm(e)
    if (!pt) return
    if (tool === 'erase' || isPenEraser(e)) {
      beginEraseStroke(e, pt)
      return
    }
    if (removeVertexMode && target?.kind === 'line' && target.vi !== undefined && target.poly.length > 3) {
      const { poly, vi } = target
      drag.tap(e, () => reshapeLine(dropVertex(poly, vi)))
      return
    }
    // A shape in progress takes every click, wherever it lands - that is what makes it
    // possible to draw over something that is already there.
    if (polyDraft) {
      beginPolyStroke(e, pt)
      return
    }
    if (lineDraft) {
      beginDraftStroke(e, pt, (at) => advanceLineDraft(lineDraft, at))
      return
    }
    if (boxDraft) {
      beginDraftStroke(e, pt, finishBoxDraft)
      return
    }
    // Armed scissors: the press starts the cut stroke, wherever it lands.
    if (cutArmed) {
      beginDrag(e, { mode: 'cut', from: pt, to: pt })
      return
    }
    // Shift-click (or Multi toggle): add/remove the hit item from the merge set instead of
    // selecting. Not on a handle, where Shift modifies the drag (angle snapping).
    const mods = mergeModifiers(e, touchModsRef.current)
    const forced = tool === 'draw' && mods.ctrl
    const onHandle = !forced && target !== undefined && (
      target.kind === 'element' ? target.corner !== undefined
      : target.kind === 'group' ? target.handle !== undefined || target.rotate === true
      : target.vi !== undefined || target.ei !== undefined || target.rotate === true)
    if ((e.shiftKey || multiToggle) && !onHandle) {
      beginDrag(e, { mode: 'lasso', from: pt, to: pt, adds: true })
      return
    }
    // The pen draws wherever it is put down, a click as much as a drag: a column inside
    // its table, a line inside the descender of the one above, the box just drawn and
    // still selected included. Only a handle is grabbed while it is loaded; picking
    // things is the select tool's.
    const drawing = tool === 'draw' && !onHandle
    if (target && !drawing) {
      if (target.kind === 'group') beginGroupDrag(e, pt, target)
      else if (target.kind === 'element') {
        if (target.corner) beginDrag(e, { mode: 'resize', id: target.id, corner: target.corner, bbox: target.bbox })
        else beginDrag(e, { mode: 'move', id: target.id, from: pt, origin: target.bbox, bbox: target.bbox })
      } else {
        const of = target.of ?? 'line'
        if (target.rotate) {
          const center = polyCenter(target.poly)
          beginDrag(e, { mode: 'lrotate', of, id: target.id, origin: target.poly, center,
                         from: angleAround(center, pt, aspect), poly: target.poly })
        } else if (target.vi !== undefined)
          beginDrag(e, { mode: 'lvertex', of, id: target.id, vi: target.vi, origin: target.poly, poly: target.poly })
        else if (target.ei !== undefined)
          beginDrag(e, { mode: 'ledge', of, id: target.id, ei: target.ei, from: pt, origin: target.poly, poly: target.poly })
        else beginDrag(e, { mode: 'lmove', of, id: target.id, from: pt, origin: target.poly, poly: target.poly })
      }
      return
    }
    if (tool !== 'draw' && e.pointerType === 'touch' && combinedStack(pt).length) {
      drag.tap(e, () => {
        setMergeSet(new Set())
        selectAt(pt)
      })
      return
    }
    if (mergeSet.size) setMergeSet(new Set())
    if (tool !== 'draw') {
      if (!selectAt(pt)) beginDrag(e, { mode: 'lasso', from: pt, to: pt, adds: false })
      return
    }
    if ((drawingLines && linePenShape === 'polygon') || drawingOutlines) beginPolyStroke(e, pt)
    else if (drawingLines || drawingTurnedBox) beginDrag(e, { mode: 'lside', from: pt, to: pt })
    else beginDrag(e, { mode: 'new', from: pt, bbox: orderBbox(pt[0], pt[1], pt[0], pt[1]) })
  }

  // The keydown listener is bound once, so it must not close over these: reading
  // them through a ref keeps one subscription and removes the stale-closure risk.
  const editActionValues = {
    undo, redo, pickClass, setTool, finishPolyDraft, toggleLayoutChecked, toggleLinesChecked, commitDelete, commitBbox, stepStack,
    commitLineDelete, commitSetDelete, commitMerge, turnSelectedLine, selKind, selectedId, activeLine,
    curId: curSelId(),
    selected, selectedLine, mergeSet,
  }
  const editActions = useRef(editActionValues)
  editActions.current = editActionValues
  const loupeRotate = useRef<(dir?: 1 | -1) => void>(() => {})
  loupeRotate.current = (dir = 1) => rotateLine(loupeLine, dir)
  const hkRef = useRef(hk) // resolved hotkeys, read at keypress so remaps take effect live
  hkRef.current = hk
  const loupeReocr = useRef<() => void>(() => {})
  loupeReocr.current = () => {
    const l = loupeLine
    if (l) reocrOneLine(l)
  }

  // A palette that fills itself: what the dataset has been read as, gathered once, plus
  // what the page in front of you holds - so a character typed into a correction is a key
  // at once rather than after the next fetch. Your own picks stand in until there is text.
  const [datasetChars, setDatasetChars] = useState<string[]>([])
  useEffect(() => {
    if (keyboardSource !== 'dataset') return
    getJobCharacters(jobId).then((r) => setDatasetChars(r.characters)).catch(() => undefined)
  }, [jobId, keyboardSource])
  const filled = useMemo(() => {
    if (keyboardSource !== 'dataset') return []
    const here = page
      ? page.elements.flatMap((e) => e.lines.flatMap((l) => [l.text, l.corrected_text]))
      : []
    return orderByGroups([...datasetChars, ...beyondPlain([...here, draft])])
  }, [keyboardSource, datasetChars, page, draft])
  const palette = keyboardSource === 'dataset' && filled.length > 0 ? filled : vkbd
  const hasKeys = palette.length > 0

  // In its place above the footer the keyboard reserves vertical space through --vkbd-h,
  // so it never covers the OCR list or the scan: the panels' max-height calc subtracts it.
  // Dragged elsewhere it floats where it was put and reserves nothing.
  const kbRef = useRef<HTMLDivElement | null>(null)
  const [kbBox, setKbBox] = useState({ width: 0, height: 0, areaWidth: 0, areaHeight: 0 })
  const kbVisible =
    canEdit && hasKeys && !phone &&
    (keyboardMode === 'show' || (keyboardMode === 'auto' && editingId !== null))
  const editInputRef = useRef<HTMLTextAreaElement | null>(null)
  const phoneLine = phone && canEdit ? pageLines.find((line) => line.id === editingId) : undefined
  const phoneKeys = keyboardMode === 'hide' ? [] : palette
  const onPhoneLine = phoneLine !== undefined
  const { foot: phoneFoot, covered: phoneCovered } = useVisibleFoot(onPhoneLine)
  // What stands above the footer: the picture, the characters, and the phone's own keyboard.
  const phoneTypingHeight = `calc(${phoneCovered}px + ${phoneKeys.length > 0 ? 5 : 2}rem)`
  useLayoutEffect(() => {
    const el = kbRef.current
    const area = el?.parentElement
    if (!el || !area) {
      setKbBox({ width: 0, height: 0, areaWidth: 0, areaHeight: 0 })
      return
    }
    const measure = () => setKbBox({
      width: el.offsetWidth, height: el.offsetHeight,
      areaWidth: area.clientWidth, areaHeight: area.clientHeight,
    })
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    ro.observe(area)
    return () => ro.disconnect()
  }, [kbVisible])
  const kbHeight = kbBox.height && !kbPlace ? kbBox.height + 12 : 0
  const within = (at: number, size: number, of: number) => Math.max(0, Math.min(of - size, at - size / 2))
  const kbFloat = kbPlace && {
    left: within(kbPlace.x * kbBox.areaWidth, kbBox.width, kbBox.areaWidth),
    top: within(kbPlace.y * kbBox.areaHeight, kbBox.height, kbBox.areaHeight),
  }

  const cycleKeyboardMode = () => {
    const next = keyboardMode === 'auto' ? 'show' : keyboardMode === 'show' ? 'hide' : 'auto'
    saveSettings({ keyboard_mode: next })
  }
  useCommand('keyboardMode', cycleKeyboardMode, canEdit && hasKeys)

  // The draft is held composed, like everything on screen, so a mark typed or inserted
  // after its letter folds into it - and the caret has to be put back where that leaves it.
  // Put back as the new draft is committed, not a frame later, or a key pressed in between
  // lands wherever the browser left the caret on rewriting the value: at the end.
  const pendingCaret = useRef<{ caret: number; refocus: boolean } | null>(null)
  const editDraft = (text: string, caret: number, refocus = false) => {
    const edit = composedEdit(text, caret)
    if (refocus || edit.text !== text) pendingCaret.current = { caret: edit.caret, refocus }
    setDraft(edit.text)
  }
  useLayoutEffect(() => {
    const el = editInputRef.current
    const pending = pendingCaret.current
    if (!el || !pending) return
    pendingCaret.current = null
    if (pending.refocus) el.focus()
    el.setSelectionRange(pending.caret, pending.caret)
  })

  const insertChar = (ch: string) => {
    const el = editInputRef.current
    if (!el) return
    const start = el.selectionStart ?? draft.length
    const end = el.selectionEnd ?? draft.length
    editDraft(draft.slice(0, start) + ch + draft.slice(end), start + ch.length, true)
  }

  useLayoutEffect(() => {
    const el = editInputRef.current
    if (!el) return
    el.style.height = 'auto'
    // scrollHeight is the content alone, while the height set here is border-box, so the
    // borders have to be added back or the last row is clipped by them.
    el.style.height = `${el.scrollHeight + el.offsetHeight - el.clientHeight}px`
    if (onPhoneLine) el.scrollIntoView({ block: 'nearest' })
  }, [draft, editingId, onPhoneLine, phoneCovered])

  const startEdit = (line: Line) => {
    setActiveLine(line.id)
    // Only for whoever can save it: not a Viewer, nor a keyer once both keyings are in (#37).
    if (!canEdit) return
    setEditingId(line.id)
    setEditBase(line.revision)
    setDraft(displayed(line.corrected_text ?? line.text ?? ''))
  }

  // A refused save is not an error to show and forget: the other person's reading is
  // in the response, so offer the choice instead of silently overwriting either. What was
  // stored comes back, so whatever follows the save works on the line as it now is.
  const saveText = (
    line: Line, text: string | null, revision: number, how: TextSave = {},
  ): Promise<Line | null> => lineQueue(line.id, async () => {
    try {
      // A line drawn a moment ago is saved under the id the server gives it.
      const id = await edits.whenReal(line.id)
      const saved = await patchLine(id, text, book.of('line', id, revision), how)
      book.note('line', id, saved.revision)
      applyLine(saved)
      setConflict(null)
      return saved
    } catch (e) {
      const clash = conflictOf<Line>(e)
      if (clash) setConflict({ lineId: line.id, author: clash.author, theirs: clash.current, mine: text ?? '' })
      else setError((e as Error).message)
      return null
    }
  })

  const saveEdit = async (line: Line): Promise<Line | null> => {
    setEditingId(null)
    if (sameText(draft, line.corrected_text ?? line.text ?? '')) return line
    return saveText(line, draft, editBase)
  }

  // A typed correction the revert displaces comes back on offer under its author's name.
  const revert = async (line: Line) => {
    if (await saveText(line, null, line.revision)) await reloadCandidates()
  }

  const keepTheirs = () => {
    if (!conflict) return
    applyLine(conflict.theirs)
    setConflict(null)
  }

  const overwriteWithMine = async () => {
    if (!conflict) return
    setResolving(true)
    try {
      await saveText(conflict.theirs, conflict.mine, conflict.theirs.revision)
    } finally {
      setResolving(false)
    }
  }

  // Last interaction wins: keyboard navigation drops the hover so the loupe follows
  // the active line even while the cursor rests on a row. Scrolling can make the
  // browser re-dispatch hover events without the mouse moving, so hover only
  // reasserts itself once the pointer has actually changed position.
  const lastPointer = useRef<[number, number] | null>(null)
  const hoverLine = (e: React.MouseEvent, id: number) => {
    const p = lastPointer.current
    if (p && p[0] === e.clientX && p[1] === e.clientY) return
    lastPointer.current = [e.clientX, e.clientY]
    setHoveredLine(id)
  }

  const activateLine = (lineId: number, smooth = false) => {
    setActiveLine(lineId)
    setReadingCursor(null)
    setHoveredLine(null)
    rowRefs.current.get(lineId)?.scrollIntoView({ block: 'nearest', behavior: smooth ? 'smooth' : 'auto' })
  }

  /** Step down or up the readings held for the active line, and say whether the step
   *  stayed among them. Out of the last one is out of the line: the arrows walk what is on
   *  screen, and a line's readings are on screen exactly while it is the active one. */

  // The arrow keys and Enter walk what is drawn, not the pool behind it.
  const offeredLineReadings = (lineId: number): LineCandidate[] => {
    const line = pageLines.find((l) => l.id === lineId)
    if (!line) return []
    return offeredReadings(candidatesByLine.get(lineId) ?? [], line.corrected_text ?? line.text ?? '',
                           line.text ? { text: line.text, author: line.text_author } : null)
  }

  const stepReading = (move: 1 | -1): boolean => {
    if (activeLine === null) return false
    const held = offeredLineReadings(activeLine)
    if (held.length === 0) return false
    const at = held.findIndex((c) => c.id === readingCursor)
    if (at === -1) {
      if (move === -1) return false          // upwards out of a line is the line above it
      setReadingCursor(held[0].id)
      return true
    }
    const next = at + move
    if (next < 0 || next >= held.length) {
      setReadingCursor(null)
      return move === -1                     // back onto the line itself, not past it
    }
    setReadingCursor(held[next].id)
    return true
  }

  // Landing on a page in review mode jumps straight to the line that brought us
  // here; keyed on page id so re-renders from an edit do not re-arm.
  // keyed on threshold too: tightening it can drop the active line out of the queue
  useEffect(() => {
    if (!reviewMode || !page || !queue) return
    const key = `${page.id}:${queue.max_conf}`
    if (armedFor.current === key) return
    armedFor.current = key
    setStage((s) => (s === 'element' ? 'page' : s))
    const want = pendingLine.current ?? queue.lines.find((l) => l.page_id === page.id)?.id ?? null
    pendingLine.current = null
    if (want !== null) activateLine(want)
  }, [reviewMode, page, queue])

  // Checking off the last line carries on to the next page, so a finished page is left
  // in the same motion that finished it.
  useEffect(() => {
    if (pendingFirstLine.current === null || !page || page.id !== pendingFirstLine.current) return
    const first = sortedPageLines[0]
    if (!first) return
    pendingFirstLine.current = null
    setStage((st) => (st === 'element' ? 'page' : st))
    activateLine(first.id)
  }, [page, sortedPageLines])

  // A link from an evaluation names the line it is about. It is selected once, when the
  // page's lines arrive, and then the person is free to move on.
  const lineParam = Number(searchParams.get('line')) || null
  const openedLine = useRef<number | null>(null)
  useEffect(() => {
    if (lineParam === null || openedLine.current === lineParam) return
    if (!pageLines.some((l) => l.id === lineParam)) return
    openedLine.current = lineParam
    setStage((st) => (st === 'element' ? 'page' : st))
    activateLine(lineParam)
  }, [lineParam, pageLines])

  // Walks the job-wide queue, crossing page boundaries on its own.
  const gotoQueued = useCallback(
    (delta: 1 | -1) => {
      if (!queue) return
      const lines = queue.lines
      const cur = lines.findIndex((l) => l.id === activeLine)
      const here = page?.idx ?? -1
      const target = cur !== -1 ? lines[cur + delta]
        : delta === 1 ? lines.find((l) => l.page_idx >= here)
        : lines.findLast((l) => l.page_idx < here)
      if (!target) return
      if (String(target.page_id) === pageId) {
        setActiveLine(target.id)
        setReadingCursor(null)
        rowRefs.current.get(target.id)?.scrollIntoView({ block: 'nearest' })
        return
      }
      pendingLine.current = target.id
      navigate(`/jobs/${jobId}/pages/${target.page_id}?review=${maxConf}${reviewRun ? `&run=${reviewRun}` : ''}`)
    },
    [queue, activeLine, page, pageId, jobId, maxConf, reviewRun, navigate],
  )

  /** The whole of what Shift+Enter means: this line is done with, so it is checked off and
   *  the keyboard moves to the next one - over the page break where that was the last. */
  const checkAndAdvance = (line: Line) => {
    const list = reviewMode ? reviewLines : stage === 'element' ? listLines : sortedPageLines
    const at = list.findIndex((l) => l.id === line.id)
    if (canCheck) void toggleLineChecked(line, true)
    else if (canTick) void toggleLineDone(line, true)
    if (reviewMode) return gotoQueued(1)
    if (at !== -1 && at + 1 < list.length) return activateLine(list[at + 1].id)
    // Last line of the page: on to the next one, first line focused. Within an element the
    // rest of the page is still ahead, so that stays put.
    if (stage === 'element' || !page) return
    const next = stepPage(orderedPages, page.idx, 1)
    if (next) {
      pendingFirstLine.current = next.id
      navigate(`/jobs/${jobId}/pages/${next.id}`)
    }
  }

  // From the open page's place, which an annotator's list need not hold: one of someone
  // else's pages opened from a link.
  const beside = (delta: 1 | -1) => (openIdx !== undefined && stepPage(orderedPages, openIdx, delta)) || null
  const gotoPage = (delta: 1 | -1) => {
    const next = beside(delta)
    if (next) navigate(`/jobs/${jobId}/pages/${next.id}`)
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target
      if (t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement) return
      if (e.key === '?' && editingId === null) {
        e.preventDefault()
        setSheetOpen((v) => !v)
        return
      }
      if (e.key === ' ' && editing && editingId === null) {
        e.preventDefault() // the page must not scroll under the hand
        if (!e.repeat) setSpaceHeld(true)
        return
      }
      if (e.key === 'Alt' && editing && editingId === null) {
        if (!e.repeat) setAltHeld(true)
        return
      }
      if (e.key === 'Control' || e.key === 'Meta') setCtrlHeld(true)
      if (e.key === 'Escape') {
        if (armed) arm(null)
        else if (editingId !== null) setEditingId(null)
        else if (drag.isDragging()) drag.cancel()
        else if (tool === 'hand') setTool('select')
        else if (lineDraft || boxDraft || polyDraft) dropDraft()
        else if (cutArmed) {
          setCutArmed(false)
          setCutPos(null)
        } else if (mergeSet.size) setMergeSet(new Set())
        // Letting go of what is selected comes before leaving: Escape steps back one
        // thing at a time, and the selection is the innermost thing there is. An element
        // nobody has selected has nothing to list, so letting go of it is the way out.
        else if (curSelId() !== null) {
          letGo()
        } else if (editing) setEditing(false)
        else if (stage === 'element') backToPage()
        else navigate(`/jobs/${jobId}`)
        return
      }
      // A corner put in the wrong place is taken back rather than starting over.
      if (polyDraft && (e.key === 'Backspace' || e.key === 'Delete')) {
        e.preventDefault()
        setPolyDraft((prev) => (prev && prev.length > 1 ? prev.slice(0, -1) : null))
        return
      }
      if (editingId !== null) return
      const combo = eventCombo(e)
      // '' is a bare modifier press, and also what an unbound command holds.
      if (!combo) return
      if (combo === hkRef.current.edit && canEditShape) {
        e.preventDefault()
        setEditing((v) => !v)
        return
      }
      if (combo === hkRef.current.rotateCw && canEditShape) {
        e.preventDefault()
        loupeRotate.current(1)
        return
      }
      if (combo === hkRef.current.rotateCcw && canEditShape) {
        e.preventDefault()
        loupeRotate.current(-1)
        return
      }
      if (combo === hkRef.current.reocr && canReread) {
        e.preventDefault()
        loupeReocr.current()
        return
      }
      // Edits recorded outside edit mode (a line thrown out of the reading list) are
      // taken back the same way, so undo does not wait for edit mode.
      if (combo === 'ctrl+shift+z' || combo === 'meta+shift+z' || combo === 'ctrl+y') {
        e.preventDefault()
        void editActions.current.redo()
        return
      }
      if (combo === 'ctrl+z' || combo === 'meta+z') {
        e.preventDefault()
        void editActions.current.undo()
        return
      }
      if (editing) {
        const a = editActions.current
        if (combo === hkRef.current.toolSelect) { e.preventDefault(); a.pickClass(null); return }
        if (combo === hkRef.current.toolHand) { e.preventDefault(); a.setTool('hand'); return }
        if (combo === hkRef.current.toolDraw) { e.preventDefault(); a.setTool('draw'); return }
        if (combo === hkRef.current.toolErase) { e.preventDefault(); a.setTool('erase'); return }
        if (e.key === 'Enter' && polyDraft) {
          e.preventDefault()
          a.finishPolyDraft()
          return
        }
        if (combo === hkRef.current.verify) { e.preventDefault(); a.toggleLayoutChecked(); return }
        // + / - step the containment stack (QWERTZ-friendly; [ ] need AltGr).
        if (e.key === '+' || e.key === '=' || e.key === '-') {
          e.preventDefault()
          a.stepStack(e.key === '-' ? -1 : 1)
          return
        }
        // s arms the scissors on the selection; pressing it again puts them away.
        if (combo === hkRef.current.split && a.curId !== null) {
          e.preventDefault()
          setCutArmed((v) => !v)
          return
        }
        if (combo === hkRef.current.lineTurnCw || combo === hkRef.current.lineTurnCcw) {
          if (a.selKind !== 'line') return
          e.preventDefault()
          a.turnSelectedLine(combo === hkRef.current.lineTurnCw ? TURN_STEP_DEG : -TURN_STEP_DEG)
          return
        }
        // m merges the shift-selected set (falls back to the single selection).
        if (combo === hkRef.current.merge) {
          e.preventDefault()
          const ids = a.mergeSet.size >= 2 ? [...a.mergeSet] : []
          if (ids.length >= 2) a.commitMerge(mergeKind.current, ids)
          return
        }
        if (/^[0-9]$/.test(e.key)) {
          const cls = layoutClasses[e.key === '0' ? 9 : Number(e.key) - 1]
          if (cls && cls !== LINE_CLASS) {
            e.preventDefault()
            a.pickClass(cls)
          }
          return
        }
        if (e.key === 'Delete' || e.key === 'Backspace') {
          e.preventDefault()
          // A gathered set goes together; otherwise it is the single selection.
          if (a.mergeSet.size) a.commitSetDelete(mergeKind.current, [...a.mergeSet])
          else if (a.selKind === 'line' && a.activeLine !== null) a.commitLineDelete(a.activeLine)
          else if (a.selKind === 'element' && a.selectedId !== null) a.commitDelete(a.selectedId)
          return
        }
        // Nudge (elements only) must come before page nav, which preventDefaults arrows.
        if (e.shiftKey && e.key.startsWith('Arrow') && a.selKind === 'element' && a.selected) {
          e.preventDefault()
          const step = 0.002
          const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0
          const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0
          a.commitBbox(a.selected.id, moveBbox(a.selected.bbox, dx, dy))
          return
        }
      }
      if (e.key === 'ArrowRight' || combo === hkRef.current.nextPage) {
        e.preventDefault()
        gotoPage(1)
        return
      }
      if (e.key === 'ArrowLeft' || combo === hkRef.current.prevPage) {
        e.preventDefault()
        gotoPage(-1)
        return
      }
      if (!canLineNav) return
      // The readings' own key: in review mode the arrows keep to the flagged lines, so this
      // is the way into the readings under one, and on through them back to the line.
      if (combo === hkRef.current.readings && activeLine !== null) {
        e.preventDefault()
        stepReading(1)
        return
      }
      const list = reviewMode ? reviewLines : stage === 'element' ? listLines : sortedPageLines
      const move =
        e.key === 'ArrowDown' || combo === hkRef.current.lineDown
          ? 1
          : e.key === 'ArrowUp' || combo === hkRef.current.lineUp
            ? -1
            : 0
      // Walking the lines hands the keyboard to the list, so whatever button was clicked
      // last lets go of it: Enter otherwise presses that button again and never reaches the
      // line - or the reading - the cursor has arrived on.
      const held = move !== 0 && e.target instanceof HTMLElement ? e.target.closest('button, a') : null
      if (held instanceof HTMLElement) held.blur()
      if (move !== 0 && reviewMode) {
        e.preventDefault()
        gotoQueued(move)
        return
      }
      if (move !== 0 && list.length > 0) {
        e.preventDefault()
        // Down walks into the active line's readings before leaving it, and up walks back
        // out through them, so the arrows follow the list as it is drawn.
        if (stepReading(move as 1 | -1)) return
        const cur = list.findIndex((l) => l.id === activeLine)
        const next =
          cur === -1
            ? move === 1
              ? 0
              : list.length - 1
            : Math.min(list.length - 1, Math.max(0, cur + move))
        activateLine(list[next].id)
        return
      }
      if (e.key === 'Enter' && activeLine !== null) {
        if (e.target instanceof HTMLElement && e.target.closest('button, a')) return
        const cur = list.findIndex((l) => l.id === activeLine)
        const line = list[cur]
        if (!line) return
        e.preventDefault()
        // On a reading, Enter takes it: the same as clicking the row it is sitting on.
        if (readingCursor !== null && !e.shiftKey) {
          const held = offeredLineReadings(activeLine).find((c) => c.id === readingCursor)
          if (held && canEdit) acceptCandidate(line, held)
          return
        }
        if (e.shiftKey) checkAndAdvance(line)
        else startEdit(line)
      }
    }
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === ' ') setSpaceHeld(false)
      if (e.key === 'Alt') setAltHeld(false)
      if (e.key === 'Control' || e.key === 'Meta') setCtrlHeld(false)
    }
    const onBlur = () => {
      setSpaceHeld(false)
      setAltHeld(false)
      setCtrlHeld(false)
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('keyup', onKeyUp)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('keyup', onKeyUp)
      window.removeEventListener('blur', onBlur)
    }
  }, [jobId, pageId, openIdx, orderedPages, user, stage, navigate, editingId, activeLine, listLines, sortedPageLines, showLines,
      canLineNav, reviewMode, reviewLines, gotoQueued, editing, selectedId, layoutClasses, cutArmed, mergeSet,
      canEdit, canEditShape, canReread, drag, lineDraft, boxDraft, polyDraft, tool, armed, readingCursor, candidatesByLine])

  const elementById = useMemo(() => new Map(elements.map((e) => [e.id, e])), [elements])
  // What the overlays draw: the region list can mute individual boxes.
  const shownElements = useMemo(
    () => (hiddenEls.size ? elements.filter((e) => !hiddenEls.has(e.id)) : elements),
    [elements, hiddenEls])
  const shownContainers = useMemo(
    () => (hiddenEls.size ? containers.filter((e) => !hiddenEls.has(e.id)) : containers),
    [containers, hiddenEls])

  const overlayClick = useCallback(
    (e: React.MouseEvent) => {
      const el = elementById.get(Number((e.target as Element).getAttribute?.('data-id')))
      if (el) selectElement(el)
    },
    [elementById],
  )
  const overlayOver = useCallback((e: React.MouseEvent) => {
    const id = Number((e.target as Element).getAttribute?.('data-id'))
    setHoveredEl(id || null)
  }, [])

  // A fifth, deliberately unmemoized layer: it changes on every mousemove, so its
  // state must never reach contextRects/contextLabels or their raster cache is lost.
  // One layer for boxes and lines. It renders both, and the selected item's handles
  // (8-corner box handles for an element, vertex plus edge handles for a line).
  const editLayer = () => {
    const liveBox = dragView && (dragView.mode === 'move' || dragView.mode === 'resize') ? dragView : null
    // An element with an outline is reshaped like a line, by corners and sides; one
    // without is a box with its eight handles.
    const putAside = focusing && drafting
    const box = curEl && !curOutlined && !putAside ? (liveBox && liveBox.id === curEl.id ? liveBox.bbox : curEl.bbox) : null
    const livePoly =
      dragView && (dragView.mode === 'lvertex' || dragView.mode === 'ledge' || dragView.mode === 'lmove'
                   || dragView.mode === 'lrotate')
        ? dragView
        : null
    const edited: { of: Outlined; id: number; ring: Ring } | null = putAside ? null : curLine
      ? { of: 'line', id: curLine.id, ring: curLine.polygon }
      : curOutlined ? { of: 'element', id: curOutlined.id, ring: curOutlined.polygon! } : null
    const poly = edited
      ? (livePoly && livePoly.id === edited.id && livePoly.of === edited.of ? livePoly.poly : edited.ring)
      : null
    const outlineTarget = (extra: { vi?: number; ei?: number; rotate?: boolean } = {}) =>
      ({ kind: 'line' as const, of: edited!.of, id: edited!.id, poly: poly!, ...extra })
    // While the hand is held a drawing waits: nothing runs on to the pointer.
    const aim = handTool ? null : drawCursor
    const drawBox = dragView?.mode === 'new' ? dragView.bbox
      : boxDraft && aim ? orderBbox(boxDraft[0], boxDraft[1], aim[0], aim[1])
      : null
    const lassoBox = dragView?.mode === 'lasso'
      ? orderBbox(dragView.from[0], dragView.from[1], dragView.to[0], dragView.to[1])
      : null
    // The Line pen's preview: the side while it is laid down, then the whole rectangle
    // following the pointer until the height is clicked.
    const draftSide: [Pt, Pt] | null =
      dragView?.mode === 'lside' ? [dragView.from, dragView.to]
      : lineDraft ? [lineDraft.a, lineDraft.b ?? aim ?? lineDraft.a]
      : null
    const draftQuad = lineDraft?.b && aim ? angledQuad(lineDraft.a, lineDraft.b, aim, aspect) : null
    // The polygon pen: what has been clicked, the band to the cursor, and whether that
    // cursor is near enough to the first corner to close on it.
    const draftPoly = polyDraft && aim ? [...polyDraft, aim] : polyDraft
    const closing = !!polyDraft && polyDraft.length >= 3 && !!aim
      && screenDistance(polyDraft[0], aim) <= CLOSE_SLOP_PX
    const rotateHandle = poly ? rotateHandleAnchor(poly, aspect) : null
    const handlesShown = !(forcingDraw || penOnlyDraws) || !!liveBox || !!livePoly
    const turning = dragView?.mode === 'lrotate' ? dragView : null
    // The scissors' preview: the stroke being drawn, and the cut it will make - across
    // the line where the stroke crosses it, or along one axis of a box.
    const cutting = dragView?.mode === 'cut' ? dragView : null
    const cutStroke: [Pt, Pt] | null = cutting ? [cutting.from, cutting.to] : cutPos ? cutAcross(cutPos) : null
    const cutLine: [Pt, Pt] | null = (() => {
      if (!cutArmed || !cutStroke) return null
      if (poly && edited?.of === 'line') return (poly.length === 4 ? quadCrossing : polygonCrossing)(poly, cutStroke[0], cutStroke[1])
      const bounds = box ?? curOutlined?.bbox
      if (!bounds) return null
      const [from, to] = cutStroke
      const upright = Math.abs(to[1] - from[1]) >= Math.abs((to[0] - from[0]) * aspect)
      const mid: Pt = [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2]
      if (upright) return mid[0] > bounds[0] && mid[0] < bounds[2] ? [[mid[0], bounds[1]], [mid[0], bounds[3]]] : null
      return mid[1] > bounds[1] && mid[1] < bounds[3] ? [[bounds[0], mid[1]], [bounds[2], mid[1]]] : null
    })()
    const inMerge = (kind: 'element' | 'line', id: number) => mergeKind.current === kind && mergeSet.has(id)
    // Two or more gathered shapes are one selection: each is outlined, and the frame around
    // them all - not the primary shape's own handles - moves, scales and turns them.
    const groupDrag = dragView && (dragView.mode === 'gmove' || dragView.mode === 'gscale' || dragView.mode === 'gturn')
      ? dragView : null
    const group = groupDrag ? groupDrag.shapes : groupShapes()
    const grouped = group.length >= 2
    const groupTurn = groupDrag?.mode === 'gturn' ? groupDrag : null
    const frame = grouped ? frameOf(ringsOf(groupTurn ? groupTurn.origin : group)) : null
    const frameRing = frame && (groupTurn ? turnedAbout(boxRing(frame), groupTurn.center, groupTurn.turn, aspect) : boxRing(frame))
    const frameTurn = frameRing && groupTurns ? rotateHandleAnchor(frameRing, aspect) : null
    const groupLive = new Map(groupDrag ? groupDrag.shapes.map((s) => [`${s.kind}${s.id}`, s.ring]) : [])
    const singleShown = handlesShown && !grouped
    const caught = lassoBox && caughtBy(lassoBox)
    const isCaught = (kind: 'element' | 'line', id: number) => caught?.kind === kind && caught.ids.includes(id)
    // What is being drawn or reshaped, by its bounds: the shapes close to it step back so
    // that the ink they cover can be seen.
    const working: Bbox | null = !dimNearby ? null
      : drawBox ?? liveBox?.bbox
        ?? (livePoly ? frameOf([livePoly.poly]) : groupDrag ? frameOf(groupDrag.shapes.map((s) => s.ring))
          : draftQuad ? frameOf([draftQuad]) : draftSide ? frameOf([draftSide]) : draftPoly ? frameOf([draftPoly]) : null)
    const nearX = NEAR_PX / screenDistance([0, 0], [1, 0])
    const nearY = NEAR_PX / screenDistance([0, 0], [0, 1])
    const dims = (kind: 'element' | 'line', id: number, bounds: () => Bbox) =>
      !!working && !inHand(kind, id) && boundsNear(bounds(), working, nearX, nearY)
    return (
      <div
        className="absolute inset-0 select-none"
        style={{
          cursor: wheelHeld ? 'grabbing' : handTool ? 'grab'
            // The brush circle is the cursor while erasing; a second one beside it only
            // makes the aim harder to read.
            : tool === 'erase' ? 'none'
            : cutArmed || dragView?.mode === 'new' || dragView?.mode === 'lside'
              || lineDraft || boxDraft || polyDraft
            ? 'crosshair' : 'default',
          touchAction: 'none',
          WebkitTouchCallout: 'none',
        }}
        onPointerDown={(e) => onEditPointerDown(e)}
        onPointerMove={(e) => {
          if (tool !== 'erase' && !cutArmed && !lineDraft && !boxDraft && !polyDraft) return
          const pt = toNorm(e)
          if (!pt) return
          inNextFrame(() => {
            if (tool === 'erase') setBrushAt(pt)
            if (cutArmed) setCutPos(pt)
            if (lineDraft || boxDraft || polyDraft) setDrawCursor(pt)
          })
        }}
        onPointerLeave={() => setBrushAt(null)}
        onContextMenu={(e) => {
          if (!polyDraft) return
          e.preventDefault()
          finishPolyDraft()
        }}
      >
        <svg viewBox={PAGE_VIEW} preserveAspectRatio="none" className="absolute inset-0 h-full w-full">
          {visibleElements.map((el) => {
            const dimmed = dims('element', el.id, () => el.bbox)
            const picked = inMerge('element', el.id) || isCaught('element', el.id)
            const ghost = ((!!liveBox || (!!livePoly && livePoly.of === 'element')) && curEl?.id === el.id)
              || groupLive.has(`element${el.id}`)
            const sel = (selKind === 'element' && el.id === selectedId) || (grouped && inMerge('element', el.id))
            const lit = el.id === hoveredEl
            const Shape = outlines && el.polygon ? 'polygon' : 'rect'
            return (
              <Shape
                key={`e${el.id}`}
                data-testid="region-box"
                data-id={el.id}
                data-shape={Shape === 'polygon' ? 'outline' : 'box'}
                data-merged={inMerge('element', el.id) || undefined}
                data-caught={isCaught('element', el.id) || undefined}
                data-dimmed={dimmed || undefined}
                data-hovered={lit || undefined}
                {...(Shape === 'polygon'
                  ? { points: ringPoints(el.polygon!) }
                  : boxAttrs(el.bbox))}
                fill={dimmed ? 'transparent' : picked
                  ? (ghost ? 'transparent' : GATHERED_TINT)
                  // A container encloses the rest, so its tint would wash over theirs; the
                  // selected shape stays clear to show the ink its corners are set against.
                  : lit || (showFill && !sel && el.kind !== 'container')
                    ? classColor(el.class_name, lit && showFill ? 0.3 : 0.15) : 'transparent'}
                stroke={classColor(el.class_name)}
                strokeWidth={dimmed ? 1 : sel || lit || picked ? 2.5 : 1.25}
                strokeOpacity={dimmed ? DIMMED_OPACITY : ghost ? 0.4 : 1}
                strokeDasharray={ghost || el.kind === 'container' ? '4 3' : undefined}
                vectorEffect="non-scaling-stroke"
                pointerEvents="none"
              />
            )
          })}
          {heldByOthers.map(({ username, id }) => {
            const el = visibleElements.find((e) => e.id === id)
            return el && (
              <rect
                key={`held-${username}-${id}`}
                data-testid="presence-box"
                data-id={id}
                data-user={username}
                {...boxAttrs(el.bbox)}
                fill="none"
                stroke={classColor(username)}
                strokeWidth={2.5}
                strokeDasharray="6 3"
                vectorEffect="non-scaling-stroke"
                pointerEvents="none"
              />
            )
          })}
          {visibleLines.map((l) => {
            const primary = selKind === 'line' && l.id === activeLine && !grouped
            if (primary && !livePoly) return null
            const ghost = primary || groupLive.has(`line${l.id}`)
            const sel = grouped && inMerge('line', l.id)
            const erasable = tool === 'erase' && !readByAPerson(l)
            const dimmed = dims('line', l.id, () => frameOf([l.polygon]))
            const picked = inMerge('line', l.id) || isCaught('line', l.id)
            return (
              <polygon
                key={`l${l.id}`}
                data-testid="line-poly"
                data-id={l.id}
                data-merged={inMerge('line', l.id) || undefined}
                data-caught={isCaught('line', l.id) || undefined}
                data-dimmed={dimmed || undefined}
                points={ringPoints(l.polygon)}
                fill={dimmed ? 'transparent' : picked
                  ? (ghost ? 'transparent' : GATHERED_TINT)
                  : showFill && !ghost ? lineFill.get(l.id) : 'transparent'}
                stroke={ghost || sel || picked || erasable ? 'var(--ui-accent)' : 'color-mix(in srgb, var(--ui-accent) 55%, transparent)'}
                strokeWidth={dimmed ? 1 : ghost || sel || picked ? 2.5 : erasable ? 1.5 : 1}
                strokeOpacity={dimmed ? DIMMED_OPACITY : ghost ? 0.4 : 1}
                strokeDasharray={ghost ? '4 3' : undefined}
                vectorEffect="non-scaling-stroke"
                pointerEvents="none"
              />
            )
          })}
          {/* With the eraser in hand, every corner a plain sweep can take: one zero-length
              stroke per corner, whose round cap is a dot that keeps its size under zoom. */}
          {tool === 'erase' && visibleLines.filter((l) => !readByAPerson(l)).map((l) => (
            <path
              key={`c${l.id}`}
              data-testid="line-erase-corners"
              data-id={l.id}
              data-corners={l.polygon.length}
              d={l.polygon.map(([x, y]) => `M${inUnits(x)} ${inUnits(y)}h0`).join('')}
              stroke="var(--ui-accent)"
              strokeWidth={6}
              strokeLinecap="round"
              vectorEffect="non-scaling-stroke"
              pointerEvents="none"
            />
          ))}
          {cutting && (
            <line {...segmentAttrs([cutting.from, cutting.to])}
                  stroke="var(--ui-danger)" strokeWidth={1} strokeDasharray="4 3" vectorEffect="non-scaling-stroke"
                  pointerEvents="none" />
          )}
          {cutLine && (
            <line data-testid="cut-preview" {...segmentAttrs(cutLine)}
                  stroke="var(--ui-danger)" strokeWidth={2} vectorEffect="non-scaling-stroke" pointerEvents="none" />
          )}
          {drawBox && penClass && (
            <rect data-testid="box-draft"
                  {...boxAttrs(drawBox)}
                  fill={classColor(penClass, 0.15)} stroke={classColor(penClass)} strokeWidth={2}
                  strokeDasharray={boxDraft ? '4 3' : undefined}
                  vectorEffect="non-scaling-stroke" pointerEvents="none" />
          )}
          {lassoBox && (
            <rect data-testid="lasso-box"
                  {...boxAttrs(lassoBox)}
                  fill="color-mix(in srgb, var(--ui-warn) 12%, transparent)" stroke="var(--ui-warn)" strokeWidth={1.5} strokeDasharray="4 3"
                  vectorEffect="non-scaling-stroke" pointerEvents="none" />
          )}
          {/* Under each line being drawn, so its colour shows on paper and ink alike. */}
          {[draftPoly, draftQuad && [...draftQuad, draftQuad[0]], draftSide].map((path, i) => path && path.length > 1 && (
            <polyline key={`c${i}`} points={ringPoints(path)}
                      fill="none" stroke="white" strokeOpacity={0.85} strokeWidth={5} strokeLinejoin="round"
                      vectorEffect="non-scaling-stroke" pointerEvents="none" />
          ))}
          {draftQuad && (
            <polygon data-testid="line-draft" points={ringPoints(draftQuad)}
                     fill={classColor(LINE_CLASS, 0.15)} stroke={classColor(LINE_CLASS)} strokeWidth={1.5}
                     vectorEffect="non-scaling-stroke" pointerEvents="none" />
          )}
          {draftSide && (
            <line data-testid="line-draft-side" {...segmentAttrs(draftSide)}
                  stroke={classColor(LINE_CLASS)} strokeWidth={2.5} vectorEffect="non-scaling-stroke" pointerEvents="none" />
          )}
          {draftPoly && draftPoly.length > 1 && (
            <polyline data-testid="line-poly-draft"
                      points={ringPoints(draftPoly)}
                      fill={closing ? classColor(penColour, 0.15) : 'none'} stroke={classColor(penColour)} strokeWidth={2}
                      strokeDasharray={closing ? undefined : '5 3'}
                      vectorEffect="non-scaling-stroke" pointerEvents="none" />
          )}
          {box && !grouped && (
            /* While lines are being drawn the selected box's body lets the click through:
               a line is drawn inside a box by nature, and the box would otherwise catch
               every stroke aimed at it. Its handles stay live, so it can still be resized. */
            <rect {...boxAttrs(box)}
                  fill="transparent" stroke={classColor(curEl!.class_name)} strokeWidth={2.5}
                  vectorEffect="non-scaling-stroke" className={tool === 'draw' ? undefined : 'cursor-move'}
                  pointerEvents={drawingLines ? 'none' : undefined}
                  onPointerDown={(e) => onEditPointerDown(e, { kind: 'element', id: curEl!.id, bbox: box })} />
          )}
          {groupDrag?.shapes.map((s) => (
            <polygon key={`g${s.kind}${s.id}`} data-testid="group-shape" data-kind={s.kind} data-id={s.id}
                     points={ringPoints(s.ring)} fill={GATHERED_TINT}
                     stroke={s.kind === 'element' ? classColor(elementById.get(s.id)?.class_name ?? '') : 'var(--ui-accent)'}
                     strokeWidth={2.5} vectorEffect="non-scaling-stroke" pointerEvents="none" />
          ))}
          {frameRing && (
            /* The frame is the set's body: a press inside it moves them all, as a press on a
               selected box moves that box. Drawing tools reach through it. */
            <polygon data-testid="group-frame" data-turning={groupTurn ? true : undefined}
                     points={ringPoints(frameRing)} fill="transparent"
                     stroke="var(--ui-accent)" strokeWidth={1.5} strokeDasharray="6 4"
                     vectorEffect="non-scaling-stroke" className={tool === 'draw' ? undefined : 'cursor-move'}
                     pointerEvents={tool === 'draw' ? 'none' : undefined}
                     onPointerDown={(e) => onEditPointerDown(e, { kind: 'group' })} />
          )}
          {poly && !grouped && (
            <polygon data-testid={edited!.of === 'element' ? 'element-outline' : undefined}
                     points={ringPoints(poly)} fill="transparent"
                     stroke={edited!.of === 'element' ? classColor(curOutlined!.class_name) : 'var(--ui-accent)'}
                     strokeWidth={2.5} vectorEffect="non-scaling-stroke"
                     className={tool === 'draw' ? undefined : 'cursor-move'}
                     pointerEvents={edited!.of === 'element' && drawingLines ? 'none' : undefined}
                     onPointerDown={(e) => onEditPointerDown(e, outlineTarget())} />
          )}
        </svg>
        {showLabels && visibleElements.map((el) => {
          if (dims('element', el.id, () => el.bbox)) return null
          const carried = groupLive.get(`element${el.id}`)
          const [x, y] = carried ? frameOf([carried])
            : liveBox?.id === el.id ? liveBox.bbox
            : livePoly?.of === 'element' && livePoly.id === el.id ? [polyMinX(livePoly.poly), polyMinY(livePoly.poly)]
            : el.bbox
          return <RegionLabel key={`t${el.id}`} className={el.class_name} x={x} y={y}
                              container={el.kind === 'container'} />
        })}
        {/* Handles are DOM, not SVG: nothing keeps an SVG shape's size fixed under zoom. */}
        {polyDraft && (
          <span
            data-testid="line-poly-close"
            data-armed={closing || undefined}
            title="Click here to close the line"
            style={{
              left: `${polyDraft[0][0] * 100}%`, top: `${polyDraft[0][1] * 100}%`,
              borderColor: classColor(penColour),
              backgroundColor: closing ? classColor(penColour) : 'white',
            }}
            className={`pointer-events-none absolute rounded-full border-2 ${
              closing ? '-ml-[7px] -mt-[7px] h-[14px] w-[14px]' : '-ml-[5px] -mt-[5px] h-[10px] w-[10px]'
            }`}
          />
        )}
        {tool === 'erase' && !handTool && brushAt && (
          <span
            data-testid="erase-brush"
            style={{
              left: `${brushAt[0] * 100}%`,
              top: `${brushAt[1] * 100}%`,
              width: brushPx * 2,
              height: brushPx * 2,
              marginLeft: -brushPx,
              marginTop: -brushPx,
            }}
            className="pointer-events-none absolute rounded-full border-2 border-dashed border-danger/80 bg-danger/10"
          />
        )}
        {polyDraft && (strokeFrom === null ? polyDraft : polyDraft.slice(0, strokeFrom)).map(([x, y], i) => (
          <span
            key={i}
            data-testid="line-poly-corner"
            style={{ left: `${x * 100}%`, top: `${y * 100}%` }}
            className="pointer-events-none absolute -ml-[4px] -mt-[4px] h-[8px] w-[8px] rounded-full bg-accent"
          />
        ))}
        {boxDraft && penClass && (
          <span
            data-testid="box-draft-corner"
            title="Click again to finish the box - Escape drops it"
            style={{ left: `${boxDraft[0] * 100}%`, top: `${boxDraft[1] * 100}%`,
                     borderColor: classColor(penClass) }}
            className="pointer-events-none absolute -ml-[5px] -mt-[5px] h-[10px] w-[10px] rounded-sm border-2 bg-white/70"
          />
        )}
        {box && singleShown &&
          HANDLES.map(([corner, fx, fy]) => (
            <span
              key={corner}
              data-testid="element-handle"
              onPointerDown={(e) => onEditPointerDown(e, { kind: 'element', id: curEl!.id, corner, bbox: box })}
              style={{ left: `${(box[0] + (box[2] - box[0]) * fx) * 100}%`,
                       top: `${(box[1] + (box[3] - box[1]) * fy) * 100}%`, cursor: `${corner}-resize` }}
              className={SQUARE_HANDLE}
            />
          ))}
        {poly && singleShown &&
          poly.map(([x, y], i) => {
            const [bx, by] = poly[(i + 1) % poly.length]
            const alongX = Math.abs(bx - x) >= Math.abs(by - y)
            return (
              <span
                key={`s${i}`}
                data-testid="line-edge-handle"
                title={poly.length > 4 || edited!.of === 'element'
                  ? 'Drag: grow or shrink - hold Ctrl to move it freely - click to add a corner here'
                  : 'Drag: grow or shrink - hold Ctrl to move the edge freely'}
                onContextMenu={(e) => e.preventDefault()}
                onPointerDown={(e) => onEditPointerDown(e, outlineTarget({ ei: i }))}
                style={{ left: `${((x + bx) / 2) * 100}%`, top: `${((y + by) / 2) * 100}%`,
                         cursor: alongX ? 'ns-resize' : 'ew-resize' }}
                className={SQUARE_HANDLE}
              />
            )
          })}
        {poly && singleShown &&
          poly.map(([x, y], i) => (
            <span
              key={`v${i}`}
              data-testid="line-vertex-handle"
              title={removeVertexMode
                ? 'Tap to remove this corner'
                : poly.length === 4
                ? 'Drag: resize, keeping the angle - hold Ctrl to move this corner alone'
                  + (edited!.of === 'element' ? ' - right-click to remove it' : '')
                : 'Drag to move this corner - right-click to remove it'}
              onContextMenu={(e) => {
                e.preventDefault()
                e.stopPropagation()
                if (poly.length > 3) reshapeLine(dropVertex(poly, i))
              }}
              onPointerDown={(e) => onEditPointerDown(e, outlineTarget({ vi: i }))}
              style={{ left: `${x * 100}%`, top: `${y * 100}%`, cursor: removeVertexMode ? 'pointer' : 'grab', touchAction: 'none' }}
              className="absolute -ml-[5px] -mt-[5px] h-[10px] w-[10px] rounded-full border border-white bg-accent shadow pointer-coarse:after:absolute pointer-coarse:after:-inset-2 pointer-coarse:after:content-['']"
            />
          ))}
        {poly && singleShown && rotateHandle && (
          <>
            <span
              className="pointer-events-none absolute h-px origin-left bg-accent"
              style={{ left: `${rotateHandle.at[0] * 100}%`, top: `${rotateHandle.at[1] * 100}%`,
                       width: ROTATE_HANDLE_PX, transform: `rotate(${Math.atan2(rotateHandle.dir[1], rotateHandle.dir[0])}rad)` }}
            />
            <span
              data-testid="line-rotate-handle"
              title={`Drag to turn the ${edited!.of === 'element' ? 'element' : 'line'} - Shift snaps to ${TURN_SNAP_DEG}°`}
              onPointerDown={(e) => onEditPointerDown(e, outlineTarget({ rotate: true }))}
              style={{ left: `${rotateHandle.at[0] * 100}%`, top: `${rotateHandle.at[1] * 100}%`, cursor: 'grab',
                       touchAction: 'none',
                       transform: `translate(${rotateHandle.dir[0] * ROTATE_HANDLE_PX}px, ${rotateHandle.dir[1] * ROTATE_HANDLE_PX}px)` }}
              className={ROUND_HANDLE}
            />
          </>
        )}
        {turning && (
          <span
            data-testid="line-angle"
            className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 rounded bg-accent px-1 text-[10px] font-medium text-on-accent tabular-nums"
            style={{ left: `${turning.center[0] * 100}%`, top: `${turning.center[1] * 100}%` }}
          >
            {quadAngle(turning.poly, aspect).toFixed(1)}°
          </span>
        )}
        {frame && handlesShown && !groupTurn &&
          HANDLES.map(([handle, fx, fy]) => (
            <span
              key={`g${handle}`}
              data-testid="group-handle"
              data-handle={handle}
              title="Drag to scale them all - Shift keeps the proportions"
              onPointerDown={(e) => onEditPointerDown(e, { kind: 'group', handle })}
              style={{ left: `${(frame[0] + (frame[2] - frame[0]) * fx) * 100}%`,
                       top: `${(frame[1] + (frame[3] - frame[1]) * fy) * 100}%`, cursor: `${handle}-resize` }}
              className={SQUARE_HANDLE}
            />
          ))}
        {frameTurn && handlesShown && (
          <>
            <span
              className="pointer-events-none absolute h-px origin-left bg-accent"
              style={{ left: `${frameTurn.at[0] * 100}%`, top: `${frameTurn.at[1] * 100}%`,
                       width: ROTATE_HANDLE_PX, transform: `rotate(${Math.atan2(frameTurn.dir[1], frameTurn.dir[0])}rad)` }}
            />
            <span
              data-testid="group-rotate-handle"
              title={`Drag to turn them all - Shift snaps to ${TURN_SNAP_DEG}°`}
              onPointerDown={(e) => onEditPointerDown(e, { kind: 'group', rotate: true })}
              style={{ left: `${frameTurn.at[0] * 100}%`, top: `${frameTurn.at[1] * 100}%`, cursor: 'grab',
                       touchAction: 'none',
                       transform: `translate(${frameTurn.dir[0] * ROTATE_HANDLE_PX}px, ${frameTurn.dir[1] * ROTATE_HANDLE_PX}px)` }}
              className={ROUND_HANDLE}
            />
          </>
        )}
        {groupTurn && (
          <span
            data-testid="group-angle"
            className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 rounded bg-accent px-1 text-[10px] font-medium text-on-accent tabular-nums"
            style={{ left: `${groupTurn.center[0] * 100}%`, top: `${groupTurn.center[1] * 100}%` }}
          >
            {groupTurn.turn.toFixed(1)}°
          </span>
        )}
      </div>
    )
  }

  // Split in two so selecting an element does not invalidate the whole overlay:
  // this layer holds every rect and never changes while an element is selected,
  // so its raster stays cached. Hover and selection are drawn separately.
  const contextRects = useMemo(
    () => (
      <svg
        viewBox={PAGE_VIEW}
        preserveAspectRatio="none"
        className="absolute inset-0 h-full w-full"
        onClick={overlayClick}
        onMouseOver={overlayOver}
        onMouseLeave={() => setHoveredEl(null)}
      >
        {shownContainers.map((el) => {
          const Shape = outlines && el.polygon ? 'polygon' : 'rect'
          return (
          <Shape
            key={el.id}
            {...(Shape === 'polygon'
              ? { points: ringPoints(el.polygon!) }
              : boxAttrs(el.bbox))}
            fill="transparent"
            stroke={classColor(el.class_name)}
            strokeWidth={1}
            strokeDasharray="4 3"
            strokeOpacity={0.5}
            vectorEffect="non-scaling-stroke"
            pointerEvents="none"
          />
          )
        })}
        {shownElements.map((el) => {
          const Shape = outlines && el.polygon ? 'polygon' : 'rect'
          return (
          <Shape
            key={el.id}
            data-id={el.id}
            {...(Shape === 'polygon'
              ? { points: ringPoints(el.polygon!) }
              : boxAttrs(el.bbox))}
            data-testid="view-box"
            fill={showConfidence ? confStroke(elMinConf(el))
              : showFill ? classColor(el.class_name, 0.15) : 'transparent'}
            fillOpacity={showConfidence ? 0.12 : undefined}
            stroke={showConfidence ? confStroke(elMinConf(el)) : classColor(el.class_name)}
            strokeWidth={1.25}
            vectorEffect="non-scaling-stroke"
            className="cursor-pointer"
          />
          )
        })}
      </svg>
    ),
    [shownContainers, shownElements, showConfidence, showFill, overlayClick, overlayOver, outlines],
  )

  const contextLabels = useMemo(
    () => (
      <div className="pointer-events-none absolute inset-0">
        {shownContainers.map((el) => (
          <RegionLabel key={`c${el.id}`} className={el.class_name} x={el.bbox[0]} y={el.bbox[1]} container />
        ))}
        {shownElements.map((el) => (
          <RegionLabel key={el.id} className={el.class_name} x={el.bbox[0]} y={el.bbox[1]} />
        ))}
      </div>
    ),
    [shownContainers, shownElements],
  )

  const highlightRects = () => {
    const ids = [...new Set([selected?.id, hoveredEl].filter((v): v is number => !!v))]
    const hot = ids.map((id) => elementById.get(id)).filter((e): e is PageElement => !!e)
    if (!hot.length) return null
    return (
      <svg viewBox={PAGE_VIEW} preserveAspectRatio="none" className="pointer-events-none absolute inset-0 h-full w-full">
        {hot.map((el) => (
          <rect
            key={el.id}
            {...boxAttrs(el.bbox)}
            fill={showConfidence ? confStroke(elMinConf(el))
              : showFill && el.id !== hoveredEl ? 'none' : classColor(el.class_name, 0.15)}
            fillOpacity={showConfidence ? 0.3 : undefined}
            stroke={showConfidence ? confStroke(elMinConf(el)) : classColor(el.class_name)}
            strokeWidth={2.5}
            vectorEffect="non-scaling-stroke"
          />
        ))}
      </svg>
    )
  }

  const highlightLabel = () =>
    showLabels && selected && elementById.has(selected.id) ? (
      <RegionLabel className={selected.class_name} x={selected.bbox[0]} y={selected.bbox[1]} />
    ) : null

  const panelBox = `h-full overflow-auto ${boxChrome}`
  // The viewer draws into the pane and clips to it; the overlay is placed over the scan
  // by the surface, in pixels, so it is out of the flow and starts hidden.
  const scanPane = `relative h-full overflow-hidden touch-none select-none ${boxChrome}`
  const overlayBoxClass = 'absolute left-0 top-0 z-10 origin-top-left invisible'

  /** The region the selected line is actually cut from - the padded rectangle the crop is
   *  warped out of, which is not the polygon. On a line the backend will not deskew it is an
   *  upright box swallowing the neighbours, and that is worth being able to see. */
  const cropRegion = () => {
    if (!selectedLine || !page) return null
    const plan = cropPlan(selectedLine.polygon, aspect, selectedLine.orientation, 1, selectedLine.cut)
    return (
      <svg viewBox={PAGE_VIEW} preserveAspectRatio="none"
           data-testid="crop-region"
           data-deskewed={plan.deskewed}
           className="pointer-events-none absolute inset-0 h-full w-full">
        <polygon
          points={ringPoints(plan.quad)}
          fill="none"
          stroke={plan.deskewed ? 'var(--ui-warn)' : 'var(--ui-danger)'}
          strokeWidth="1.5"
          strokeDasharray="6 4"
          vectorEffect="non-scaling-stroke"
        />
      </svg>
    )
  }

  const overlayPolys = (lines: Line[], prefix: string) => (
    <svg
      viewBox={PAGE_VIEW}
      preserveAspectRatio="none"
      className="pointer-events-none absolute inset-0 h-full w-full"
    >
      <defs>
        {showConfidence &&
          lines.map((line) => {
            if (!line.conf_profile) return null
            // Along the line the crop laid flat, not along the page. The profile places each
            // character as a fraction of that crop's width, so a gradient left to right across
            // the bounding box - which is what objectBoundingBox units give - slides the
            // colours off the characters on anything tilted.
            const axis = cropAxis(line.polygon, aspect, line.orientation, line.cut)
            const along = axis
              ? { gradientUnits: 'userSpaceOnUse' as const,
                  ...segmentAttrs(axis) }
              : { x1: 0, y1: 0, x2: 1, y2: 0 }
            return (
              <linearGradient key={line.id} id={`${prefix}-${line.id}`} {...along}>
                {profileStops(line.conf_profile).map((s, i) => (
                  <stop key={i} offset={s.offset} stopColor={s.color} />
                ))}
              </linearGradient>
            )
          })}
      </defs>
      {lines.map((line) => {
        const hot = hoveredLine === line.id || activeLine === line.id
        const heat = showConfidence && line.conf_profile
        const tint = (percent: number) => `color-mix(in srgb, var(--ui-accent) ${percent}%, transparent)`
        // 'transparent', not 'none': the inside of a line has to keep taking the pointer.
        const fill = heat ? `url(#${prefix}-${line.id})`
          : showFill && !showConfidence
            ? activeLine === line.id ? 'transparent' : hot ? tint(45) : lineFill.get(line.id)
            : tint(hot ? 25 : 6)
        return (
          <polygon
            key={line.id}
            points={ringPoints(line.polygon)}
            data-testid="view-line"
            data-id={line.id}
            fill={fill}
            fillOpacity={heat ? (hot ? 0.7 : 0.45) : undefined}
            stroke={showConfidence ? confStroke(line.confidence) : hot ? 'var(--ui-accent)' : 'color-mix(in srgb, var(--ui-accent) 90%, transparent)'}
            strokeWidth={hot ? 2.5 : 1.5}
            vectorEffect="non-scaling-stroke"
            className="pointer-events-auto cursor-pointer"
            onMouseEnter={(e) => hoverLine(e, line.id)}
            onMouseMove={(e) => hoverLine(e, line.id)}
            onMouseLeave={() => setHoveredLine(null)}
            onClick={() => activateLine(line.id)}
          />
        )
      })}
    </svg>
  )

  /** Every reader of one line, models first and the local OCR last - the order they are
   *  weighed in. A reading the line has since been read past is not offered at all, so
   *  the OCR row here is the current one. */
  const showReadings = (line: Line, badge: HTMLElement, pinned = false) => {
    const held = (candidatesByLine.get(line.id) ?? [])
      .map((candidate) => ({
        key: String(candidate.id),
        reader: readerName(candidate.source, candidate.author),
        text: candidate.text,
        source: candidate.source,
        candidateId: candidate.id,
      }))
    const rows: Reading[] = line.text
      ? [...held, { key: 'line', reader: 'OCR', text: line.text, source: 'ocr' as const }]
      : held
    if (rows.length === 0) return
    const box = badge.getBoundingClientRect()
    // A checked line keeps the readings it was checked on, so they are not offered for deleting.
    setReadings({ rows, top: box.bottom + 4, right: window.innerWidth - box.right, pinned,
                  removable: canEdit && !line.checked })
  }

  // The rail after a line's text: one slot per thing a row can carry, kept at its width
  // whether or not this row carries it. A line gaining an edit then moves nothing beside
  // it, and the readings down the panel line up as columns instead of landing wherever
  // each row's text happened to end.
  const SLOT = 'flex shrink-0 items-center justify-end'
  // Narrow, nothing gives way: the row stacks instead, the reading on a line of its own and
  // the rail right-aligned under it, so the columns still line up down the panel.
  const ACTION_SLOT = `${SLOT} w-5 pointer-coarse:w-9`
  const RAIL_BUTTON = 'flex shrink-0 items-center justify-center rounded text-ink-subtle group-data-[hot]:text-ink-muted'

  // Settled by the models agreeing, checked by nobody: review work, and badged as such.
  // Once a person checks it, it is theirs and reads as any other correction.
  const isSettled = (line: Line) =>
    line.corrected_by?.startsWith('llm:consensus') === true && !line.checked

  const lineContent = (line: Line, hot: boolean) => (
    <>
      {/* In a label of its own, so a touch screen's margin round it takes the tap too. */}
      <label onClick={(e) => e.stopPropagation()} className="flex shrink-0 cursor-pointer items-center">
        {line.keyer_done !== undefined ? (
          <input
            type="checkbox"
            data-testid="keyer-tick"
            aria-label="Done with this line"
            checked={line.keyer_done}
            disabled={!canTick}
            onChange={(e) => toggleLineDone(line, e.target.checked)}
            title="Your own tick: done with this line. Nobody else sees it, and it does not check the line"
            className="cursor-pointer accent-series-7 disabled:cursor-default"
          />
        ) : (
          <input
            type="checkbox"
            checked={line.checked}
            disabled={!canCheck}
            onChange={(e) => toggleLineChecked(line, e.target.checked)}
            title={canCheck || line.checked ? 'Checked' : 'Waiting for an Editor to check it'}
            className="cursor-pointer accent-accent disabled:cursor-default"
          />
        )}
      </label>
      {editingId === line.id ? (
        // A textarea, not an input: a long line is shown wrapped over as many rows as it
        // takes, and clicking into it must not collapse that into one scrolling row. It is
        // still one line of transcription - Enter saves it, and a pasted break is folded
        // into a space rather than splitting it in two.
        <textarea
          ref={editInputRef}
          data-testid="line-editor"
          autoFocus
          rows={1}
          value={draft}
          onChange={(e) => {
            const typed = e.target.value.replace(/\s*\n\s*/g, ' ')
            editDraft(typed, typed === e.target.value ? e.target.selectionStart : typed.length)
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              // Shift+Enter means the same here as on the row behind it: saved, checked
              // off, on to the next line. It took two presses while the editor only ever
              // closed itself, because the key never reached the handler on the window.
              const saved = saveEdit(line)
              if (e.shiftKey) void saved.then((done) => done && checkAndAdvance(done))
            } else if (e.key === 'Escape') {
              // Escape leaves the editor, not the work: what was typed is kept, the same
              // as clicking away keeps it. Undoing a correction is the revert beside it.
              void saveEdit(line)
            }
          }}
          onBlur={() => saveEdit(line)}
          // Exactly the box the text it replaces occupied: an outline rather than a border
          // and no padding of its own, because either would make the row taller on the way
          // in and shorter on the way out, and everything below it jump by that much.
          className="w-full min-w-0 flex-1 resize-none overflow-hidden rounded bg-surface font-ocr text-sm leading-6 outline outline-1 outline-accent"
        />
      ) : (
        <span
          data-testid="line-text"
          onClick={() => startEdit(line)}
          className={`min-h-5 min-w-0 flex-1 cursor-text font-ocr text-sm leading-6 ${
            hot ? 'text-accent-ink' : 'text-ink'
          }`}
        >
          {displayed(line.corrected_text ?? line.text ?? '')}
        </span>
      )}
      {/* Narrow, the row stacks: this ends the reading's line, and the rail wraps under it. */}
      <span aria-hidden="true" className={`hidden h-0 basis-full ${phone ? '' : '@max-md:block'}`} />
      <span data-testid="edited-slot" className={`${SLOT} ${phone ? '' : 'w-14 @max-md:ml-auto pointer-coarse:@max-md:w-auto'}`}>
        {(isSettled(line) || line.corrected_text !== null) && editingId !== line.id && (
          // The chip that says the line was changed is also how the change is undone.
          <button
            type="button"
            data-testid={isSettled(line) ? 'settled-badge' : 'edited-badge'}
            disabled={!canEdit}
            onClick={(e) => { e.stopPropagation(); void revert(line) }}
            title={isSettled(line)
              ? 'Settled by the models agreeing - not checked by anyone yet. Click to revert to the OCR text'
              : 'Revert to OCR text'}
            className={`inline-flex items-center gap-0.5 rounded border px-1 text-[10px] font-medium disabled:cursor-default ${
              isSettled(line)
                ? 'border-series-7/30 bg-series-7/15 text-series-7 enabled:hover:border-series-7'
                : 'border-accent/25 bg-accent-wash text-accent-ink enabled:hover:border-accent'}`}
          >
            {isSettled(line) ? 'settled' : 'edited'}
            {canEdit && <RevertIcon />}
          </button>
        )}
      </span>
      <span className={`${SLOT} ${phone ? '' : 'w-7 pointer-coarse:@max-md:w-auto'}`}>
      {line.llm_agree_count >= 2 && (
        // Where the models agree and the local model reads something else is exactly the
        // line worth a person's eyes - and the most useful line to train on.
        <span
          data-testid="agree-badge"
          data-disputed={line.corrected_text !== null && !sameText(line.text ?? '', line.corrected_text) || undefined}
          aria-label={line.corrected_text !== null && line.text !== line.corrected_text
            ? `${line.llm_agree_count} models agree, and read it differently from the OCR model`
            : `${line.llm_agree_count} models agree`}
          onMouseEnter={(e) => { if (!readings?.pinned) showReadings(line, e.currentTarget) }}
          onMouseLeave={() => { if (!readings?.pinned) setReadings(null) }}
          onClick={(e) => { e.stopPropagation(); showReadings(line, e.currentTarget, true) }}
          title="Click to keep the readings open"
          className={`cursor-pointer rounded px-1 text-[10px] font-medium ${
            line.corrected_text !== null && line.text !== line.corrected_text
              ? 'bg-warn/15 text-warn'
              : 'bg-series-7/15 text-series-7'
          }`}
        >
          {line.llm_agree_count}×
        </span>
      )}
      </span>
      <span
        data-testid="line-confidence"
        className={`w-10 shrink-0 rounded px-1 py-0.5 text-right text-[10px] font-medium tabular-nums ${confBadgeClass(line.confidence)}`}
      >
        {line.confidence !== null ? `${Math.round(line.confidence * 100)}%` : '–'}
      </span>
      {!phone && <span aria-hidden="true" className="mx-0.5 h-3.5 w-px shrink-0 bg-line" />}
      {(!phone || line.needs_ocr) && <span className={ACTION_SLOT}>
        {line.needs_ocr ? (
          <span title="Re-reading…" className="text-accent">
            <svg className="h-3.5 w-3.5 animate-spin" viewBox="0 0 24 24" fill="none">
              <circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="3" strokeOpacity="0.25" />
              <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
            </svg>
          </span>
        ) : canReread && (
          <button type="button" onClick={(e) => { e.stopPropagation(); void reocrOneLine(line) }}
                  title="Re-run OCR on this line" aria-label="Re-run OCR on this line" className={`${RAIL_BUTTON} hover:text-accent-ink`}>
            <RereadIcon />
          </button>
        )}
      </span>}
    </>
  )

  // Readings that matched no line at all: usually a line the segmentation missed.
  const unmatchedReadings = useMemo(
    () => candidates.filter((c) => c.line_id === null && !c.dismissed),
    [candidates],
  )

  // Choosing a reading says it is the right text - the correction becomes yours, checked if
  // you may check lines, and a clash with someone else's edit is offered rather than
  // overwritten. Typed text it displaces is offered back, whichever reading is taken (#225).
  const acceptCandidate = async (line: Line, candidate: LineCandidate) => {
    const saved = await saveText(line, candidate.text, line.revision, { fromReading: true, checked: canCheck })
    if (saved) await reloadCandidates()
  }

  const lineRow = (line: Line) => {
    const hot = hoveredLine === line.id || activeLine === line.id
    const over = dropLine === line.id
    return (
      <div
        key={line.id}
        ref={(n) => {
          if (n) rowRefs.current.set(line.id, n)
          else rowRefs.current.delete(line.id)
        }}
        data-testid="line-row"
        data-line-id={line.id}
        data-hot={hot || undefined}
        data-drop-target={armed !== null || undefined}
        onMouseEnter={(e) => hoverLine(e, line.id)}
        onMouseMove={(e) => hoverLine(e, line.id)}
        onMouseLeave={() => setHoveredLine(null)}
        // A reading being dragged, or armed by a click, lands on the row it is let go over.
        // The drag handlers are always attached and read the ref: gating them on the state
        // loses a drop that arrives before the re-render that would add them.
        onDragOver={(e) => {
          if (!armedRef.current) return
          e.preventDefault()
          setDropLine(line.id)
        }}
        onDragLeave={() => setDropLine((held) => (held === line.id ? null : held))}
        onDrop={(e) => {
          const held = armedRef.current
          if (!held) return
          e.preventDefault()
          void attachReading(held, line.id)
        }}
        // Capture, so arming turns the whole row into one target: without it the click
        // would also reach the line's own text and open the editor behind the drop.
        onClickCapture={armed ? (e) => {
          e.stopPropagation()
          void attachReading(armed, line.id)
        } : undefined}
        className={`group flex items-center gap-1.5 rounded px-1 ${phone ? 'border-b border-line/60' : '@max-md:flex-wrap @max-md:gap-y-0'} ${
          over
            ? 'outline outline-2 outline-accent'
            : armed
              ? 'cursor-copy outline-dashed outline-1 outline-accent/60'
              : ''
        } ${hot && !over
          // Once the cursor is down among the readings, the line is only context: it keeps
          // a tint to say where we are, and the reading takes the colour that means focus.
          ? readingCursor !== null
            ? 'bg-accent-wash/70'
            : 'bg-accent-wash'
          : ''}`}
      >
        {lineContent(line, hot)}
        {textOnly && (
          <button type="button" data-testid="line-scan" aria-label="Show this line on the scan"
                  onClick={(e) => {
                    e.stopPropagation()
                    setSheetFor(line.id)
                  }}
                  className={RAIL_BUTTON}>
            <BoxZoomIcon />
          </button>
        )}
        {/* A phone's row keeps to the text, its check and its scan. */}
        {!phone && <span className={ACTION_SLOT}>
          {canEditShape && (
            <button type="button" data-testid="delete-line"
                    onClick={(e) => {
                      e.stopPropagation()
                      // A stray detection is deleted on the spot; a line somebody has corrected or
                      // checked is work, so it asks first even though Ctrl+Z would bring it back.
                      const own = line.checked || line.corrected_text !== null
                      if (own && !window.confirm('Delete this line? It carries a correction or a check.')) return
                      commitLineDelete(line.id)
                    }}
                    title="Delete this line and its box" aria-label="Delete line"
                    className={`${RAIL_BUTTON} hover:text-danger`}>
              <TrashIcon />
            </button>
          )}
        </span>}
        <PresenceAvatars entries={onTarget('line', line.id)} />
      </div>
    )
  }

  const lineBlock = (line: Line) => (
    <div key={`block-${line.id}`}>
      {lineRow(line)}
      {activeLine === line.id && (
        <LineCandidates
          candidates={candidatesByLine.get(line.id) ?? []}
          current={line.corrected_text ?? line.text ?? ''}
          canEdit={canEdit}
          activeId={readingCursor}
          machine={line.text ? { text: line.text, author: line.text_author } : null}
          onAccept={(candidate) => acceptCandidate(line, candidate)}
          onRelease={(candidate) => void attachReading(candidate, null)}
          onRemove={(candidate) => void deleteReading(candidate.id)}
        />
      )}
    </div>
  )

  const runPhase = async (phase: PagePhase, keepChecked: boolean) => {
    if (!page || runningJob) return
    try {
      await runPagePhase(page.id, phase, keepChecked)
      waitForJobThenReload()
    } catch (e) {
      setError((e as Error).message)
    }
  }

  // The pill speaks for the page on screen, so every ask is for that page alone - a run
  // working through the rest of the dataset is not this page being read, which is what it
  // used to go on claiming after an arrow key.
  const readsWithModels = (job?.llm_model_ids ?? []).length > 0
  const shownPage = page?.id ?? null

  // A reading runs on the worker's own cadence, so nothing here waits on it: the pill
  // below polls while anything is in flight and reloads the page once the queue drains -
  // agreement may have filled a line in the meantime.
  const reloadReadings = useCallback(async () => {
    if (shownPage === null) return
    await reloadPage()
    await reloadCandidates()
  }, [shownPage, reloadPage, reloadCandidates])

  useEffect(() => {
    if (shownPage === null || !readsWithModels) return
    let live = true
    getLlmReadStatus(jobId, [shownPage]).then((s) => { if (live) setReading(s) }).catch(() => undefined)
    return () => { live = false }
  }, [jobId, shownPage, readsWithModels])

  // Poll only while something is in flight, and reload once it stops - the same shape the
  // dataset page uses for the same worker.
  useEffect(() => {
    if (!reading?.active || shownPage === null) return
    let live = true
    const timer = window.setInterval(() => {
      if (document.hidden) return
      getLlmReadStatus(jobId, [shownPage])
        .then((status) => {
          if (!live) return
          setReading(status)
          if (!status.active) void reloadReadings()
        })
        .catch(() => undefined)
    }, 1500)
    return () => {
      live = false
      window.clearInterval(timer)
    }
  }, [reading?.active, jobId, shownPage, reloadReadings])

  // While the page is being read, the chip's x stops that reading - the call in flight
  // included - rather than only hiding the chip and leaving the answer to land anyway.
  const stopReading = () => {
    const active = reading?.active
    setReading(null)
    if (active && shownPage !== null) {
      cancelLlmRead(jobId, [shownPage]).then(() => reloadReadings()).catch((e: Error) => setError(e.message))
    }
  }

  const arm = (candidate: LineCandidate | null) => {
    armedRef.current = candidate
    setArmed(candidate)
    if (candidate) foldReadings(false)
  }

  const foldReadings = (folded: boolean) => {
    setReadingsOpenState(!folded)
    setReadingsOpen(!folded)
  }

  // Gone for good, and the agreement it was part of is worked out again without it.
  const deleteReading = async (candidateId: number) => {
    try {
      setCandidates((await removeCandidate(candidateId)).candidates)
      await reloadPage()
    } catch (e) {
      setError((e as Error).message)
    }
  }

  const attachReading = async (candidate: LineCandidate, lineId: number | null) => {
    arm(null)
    setDropLine(null)
    try {
      setCandidates((await attachCandidate(candidate.id, lineId)).candidates)
      // Putting a reading on a line says it belongs there, so the line takes it - unless
      // somebody has already reviewed that line, which is not this gesture's to undo.
      const onto = lineId === null ? undefined : pageLines.find((l) => l.id === lineId)
      if (onto && !onto.checked) await saveText(onto, candidate.text, onto.revision, { fromReading: true })
      await Promise.all([reloadPage(), reloadCandidates()])
    } catch (e) {
      setError((e as Error).message)
    }
  }

  const deleteCurrent = () => {
    if (selKind === 'line' && activeLine !== null) commitLineDelete(activeLine)
    else if (selKind === 'element' && selectedId !== null) commitDelete(selectedId)
  }

  const classRail = () => {
    // One pen class: its colour, its digit hint, and an eye to hide the class on the page.
    // A pen's shapes as one small joined control, so every row keeps room for its name.
    const shapeButton = 'px-[3px] py-0.5 [&_svg]:size-3.5'
    const shapeToggle = (shape: LinePenShape, label: string, hint: string, icon: ReactNode) => (
      <GroupButton
        on={tool === 'draw' && penClass === LINE_CLASS && linePenShape === shape}
        data-testid={`line-pen-${shape}`}
        aria-label={label}
        title={hint}
        onClick={() => pickLinePen(shape)}
        className={shapeButton}
      >
        {icon}
      </GroupButton>
    )

    const elementShapeToggle = (className: string, shape: ElementShape) => {
      const { label, hint, icon } = ELEMENT_PENS[shape]
      return (
        <GroupButton
          key={shape}
          on={tool === 'draw' && penClass === className && elementPenShape === shape}
          data-testid={`element-pen-${shape}`}
          data-class={className}
          aria-label={`${label}: ${className}`}
          title={hint}
          onClick={() => pickElementPen(className, shape)}
          className={shapeButton}
        >
          {icon}
        </GroupButton>
      )
    }

    const penGroup = (label: string, items: readonly (readonly [string, number | null])[], className?: string) => (
      <PenPanel
        heading={label}
        className={className}
        pens={items.map(([name, digit]) => ({
          key: name, label: name, color: classColor(name), digit, hidden: hidden.has(name),
        }))}
        active={tool === 'draw' ? penClass : null}
        selected={curLine ? LINE_CLASS : curEl?.class_name ?? null}
        onPick={(key) => pickClass(String(key))}
        onToggleHidden={(key) => toggleHidden(String(key))}
        onToggleAll={() => toggleClasses(items.map(([name]) => name))}
        extra={(pen) => pen.key === LINE_CLASS ? (
          <ButtonGroup aria-label="Line pen shape">
            {shapeToggle('box', 'Draw lines as a box', 'Box: three clicks - the start of the line, its end, then its height', <TurnedBoxIcon />)}
            {shapeToggle('polygon', 'Draw lines as a polygon', 'Polygon: a corner per click - click the first corner again to close it', <PolygonIcon />)}
          </ButtonGroup>
        ) : outlines ? (
          <ButtonGroup aria-label={`${pen.label} pen shape`}>
            {allowedShapes(shapeLevel).map((shape) => elementShapeToggle(String(pen.key), shape))}
          </ButtonGroup>
        ) : null}
      />
    )
    const content = layoutClasses.map((c, i) => [c, i < 10 ? (i + 1) % 10 : null] as const)
      .filter(([c]) => !containerClasses.has(c))
    const containerItems = layoutClasses.map((c, i) => [c, i < 10 ? (i + 1) % 10 : null] as const)
      .filter(([c]) => containerClasses.has(c))
    // What the selection is, and how to change it - the pills above say what the next
    // stroke will be, which is a different question and used to be answered in the same
    // place. A line's class is fixed; what it has instead is its shape.
    const selectionPanel = () => {
      if (curLine) {
        const quad = curLine.polygon.length === 4
        return (
          <div className="space-y-1">
            <div className="text-[10px] font-medium uppercase tracking-wide text-ink-subtle">
              Line shape
            </div>
            <div className="flex gap-1">
              <Toggle
                on={quad}
                data-testid="line-shape-box"
                aria-label="Make this line a box"
                title="Box: four corners kept square to each other - dragging one keeps the angle"
                onClick={() => !quad && reshapeLine(minAreaQuad(curLine.polygon, aspect))}
                className="flex flex-1 justify-center"
              >
                <TurnedBoxIcon />
              </Toggle>
              <Toggle
                on={!quad}
                data-testid="line-shape-polygon"
                aria-label="Make this line a polygon"
                title="Polygon: corners that move on their own - click a side to add one, right-click a corner to remove it"
                onClick={() => quad && reshapeLine(splitLongSides(curLine.polygon, aspect))}
                className="flex flex-1 justify-center"
              >
                <PolygonIcon />
              </Toggle>
            </div>
          </div>
        )
      }
      if (!curEl) return null
      return (
        <div className="space-y-1">
          <div className="text-[10px] font-medium uppercase tracking-wide text-ink-subtle">
            Selected
          </div>
          <Select
            size="xs"
            data-testid="selected-class"
            aria-label="Class of the selected box"
            value={curEl.raw_class_name ?? curEl.class_name}
            onChange={(e) => commitClass(curEl, e.target.value)}
            className="w-full"
          >
            {layoutClasses.filter((c) => c !== LINE_CLASS).map((c) => (
              <option key={c} value={c}>{c}</option>
            ))}
          </Select>
          {outlines && curEl.polygon && (() => {
            const ring = curEl.polygon
            const now = elementShape(ring, aspect)
            return (
              <>
                <div className="pt-1 text-[10px] font-medium uppercase tracking-wide text-ink-subtle">
                  Element shape
                </div>
                <div className="flex gap-1" data-testid="element-shape">
                  {allowedShapes(shapeLevel).map((shape) => (
                    <Toggle
                      key={shape}
                      on={now === shape}
                      data-testid={`element-shape-${shape}`}
                      aria-label={`Make this element ${ELEMENT_PENS[shape].article}`}
                      title={ELEMENT_PENS[shape].editHint}
                      onClick={() => now !== shape && commitElementPoly(curEl.id, reshaped(ring, shape, aspect))}
                      className="flex flex-1 justify-center"
                    >
                      {ELEMENT_PENS[shape].icon}
                    </Toggle>
                  ))}
                </div>
              </>
            )
          })()}
        </div>
      )
    }

    return (
      <>
        <div className="space-y-1">
          {canCheck && (
            <>
              <Toggle on={!!page?.layout_checked} onClick={toggleLayoutChecked} className="w-full">
                Layout complete <span className="opacity-60 pointer-coarse:hidden">{comboLabel(hk.verify)}</span>
              </Toggle>
              <Toggle on={!!page?.lines_checked} onClick={toggleLinesChecked} className="w-full">
                Lines complete
              </Toggle>
            </>
          )}
          <Toggle on={!!page?.fit_boxes} onClick={toggleFitBoxes} className="w-full"
                  title={'Keeps every box on this page exactly around its lines, and columns and tables around their boxes. '
                    + 'Turning it off leaves the boxes as they are.'}>
            Auto-fit boxes
          </Toggle>
          <div className="flex gap-1">
            <Button size="xs" onClick={deleteCurrent} disabled={curSelId() === null} className="flex-1">
              Delete
            </Button>
            <Button size="xs" onClick={undo} disabled={!canUndo} className="flex-1">
              Undo
            </Button>
            <Button size="xs" onClick={redo} disabled={!canRedo} className="flex-1">
              Redo
            </Button>
          </div>
        </div>
        <ToolPalette
          tool={handTool ? 'hand' : tool}
          onTool={(t) => (t === 'select' ? pickClass(null) : setTool(t))}
          capabilities={{ erase: true, detect: false }}
          bindings={{ select: hk.toolSelect, hand: hk.toolHand, draw: hk.toolDraw, erase: hk.toolErase }}
        />
        {(hasTouch || polyFinishable) && (
          <div data-testid="touch-edit-controls" className={TOUCH_GRID}>
            {hasTouch && (
              <>
                <TouchButton
                  icon={<FingerIcon />}
                  on={fingerDraws}
                  data-testid="toggle-finger"
                  title="Without a pen: one finger draws and selects, two fingers move and zoom"
                  onClick={toggleFingerDraws}
                >
                  Finger
                </TouchButton>
                <TouchButton
                  icon={<MultiIcon />}
                  on={multiToggle}
                  data-testid="toggle-multi-select"
                  title="Multi-select / lasso without holding Shift"
                  onClick={() => setMultiToggle((v) => !v)}
                >
                  Multi
                </TouchButton>
                {tool !== 'erase' && (
                  <>
                    <TouchButton
                      icon={<MergeIcon />}
                      data-testid="merge-selection"
                      title="Merge the shapes picked with Multi into one"
                      disabled={mergeSet.size < 2}
                      onClick={() => commitMerge(mergeKind.current, [...mergeSet])}
                    >
                      Merge
                    </TouchButton>
                    <TouchButton
                      icon={<CutIcon />}
                      on={cutArmed}
                      data-testid="toggle-cut"
                      title="Cut the selected shape: draw across it, or tap where it should be cut"
                      disabled={!cutArmed && (curSelId() === null || mergeSet.size > 1)}
                      onClick={toggleCut}
                    >
                      Cut
                    </TouchButton>
                  </>
                )}
                <TouchButton
                  icon={<SnapAngleIcon />}
                  on={snapToggle}
                  data-testid="toggle-snap-angle"
                  title={`Snap turns to ${TURN_SNAP_DEG}° steps and keep proportions when scaling, without holding Shift`}
                  onClick={() => setSnapToggle((v) => !v)}
                >
                  Snap
                </TouchButton>
                {!penOnlyDraws && (
                  <TouchButton
                    icon={<FreeIcon />}
                    on={freeToggle}
                    data-testid="toggle-free-reshape"
                    title="Free corner/edge drag or draw over selection without holding Ctrl"
                    onClick={() => setFreeToggle((v) => !v)}
                  >
                    Free
                  </TouchButton>
                )}
                {tool === 'erase' && (
                  <TouchButton
                    icon={<EraserIcon />}
                    on={eraseCheckedToggle}
                    wide
                    data-testid="toggle-erase-checked"
                    title="Erase checked/edited lines without holding Shift"
                    onClick={() => setEraseCheckedToggle((v) => !v)}
                  >
                    Erase checked
                  </TouchButton>
                )}
                {((curLine?.polygon.length ?? curOutlined?.polygon?.length ?? 0) > 3) && (
                  <TouchButton
                    icon={<RemoveCornerIcon />}
                    on={removeVertexMode}
                    wide
                    data-testid="toggle-remove-vertex"
                    title="Tap any corner to remove it without right-clicking"
                    onClick={() => setRemoveVertexMode((v) => !v)}
                  >
                    Remove corner
                  </TouchButton>
                )}
              </>
            )}
            <div className="col-span-3 flex gap-1 empty:hidden">
              {hasTouch && (lineDraft || boxDraft || polyDraft) && (
                <Button size="xs" data-testid="cancel-draft" onClick={dropDraft} className="flex-1">
                  Cancel shape
                </Button>
              )}
              {polyFinishable && (
                <Button
                  size="xs"
                  variant="primary"
                  data-testid="finish-poly-draft"
                  onClick={() => finishPolyDraft()}
                  className="flex-1"
                >
                  Finish shape
                </Button>
              )}
            </div>
          </div>
        )}
        {tool === 'erase' && <BrushPanel radius={brushRadius} onRadius={setBrushRadius} />}
        {/* One row, which the class lists below would otherwise squeeze when the rail is full. */}
        {penGroup('Lines', [[LINE_CLASS, null]], 'shrink-0')}
        {penGroup('Content', content)}
        {penGroup('Containers', containerItems)}
        {selectionPanel()}
        {/* Only worth showing where it does something: the lines of a page with no
            layout boxes. Inside a box the boxes carry the reading order. */}
        {unassignedLines > 0 && page && (
          <div>
            <p className="mb-1 text-[10px] font-medium uppercase tracking-wide text-ink-subtle">
              Reading order
            </p>
            <Select
              size="xs"
              data-testid="page-reading-order"
              title={page.reading_order_template
                ? `Set by the ${page.reading_order_template} template of this dataset's layout model`
                : 'How the lines of this page are ordered where no layout box orders them'}
              disabled={!!page.reading_order_template}
              className="w-full min-w-0 truncate"
              value={page.reading_order ?? ''}
              onChange={(e) => {
                const structure = e.target.value
                setPageReadingOrder(page.id, structure)
                  .then((saved) => {
                    recordEdit(saved.span)
                    return reloadPage()
                  })
                  .catch((err: Error) => fail(err))
              }}
            >
              <option value="">
                {`Dataset: ${READING_ORDER_LABEL[page.job_reading_order] ?? page.job_reading_order}`}
              </option>
              {READING_ORDERS.map((value) => (
                <option key={value} value={value}>{READING_ORDER_LABEL[value]}</option>
              ))}
            </Select>
          </div>
        )}
        <ObjectList
          heading="Regions"
          count={`${regionElements.length} · ${regionElements.reduce((n, el) => n + el.lines.length, 0) + unassignedLines} lines`}
          items={regionElements.map((el) => ({
            id: el.id,
            label: el.class_name,
            color: classColor(el.class_name),
            index: boxNumber.get(el.id) ?? el.order_idx + 1,
            group: el.class_name,
            meta: el.kind === 'container'
              ? <span className="shrink-0 text-ink-subtle" title="Holds other regions, no text">⊞</span>
              : <span className="shrink-0 tabular-nums text-ink-subtle">{el.lines.length}</span>,
            hidden: hiddenEls.has(el.id) || hidden.has(el.class_name),
            trailing: <PresenceAvatars entries={onTarget('element', el.id)} />,
            lines: el.lines.map((line) => ({
              id: line.id,
              label: LINE_CLASS,
              color: classColor(LINE_CLASS),
              index: line.order_idx + 1,
              meta: <span className="truncate text-ink-subtle">{line.corrected_text ?? line.text}</span>,
              hidden: hiddenEls.has(el.id) || hidden.has(el.class_name) || hidden.has(LINE_CLASS),
            })),
          }))}
          selectedId={selKind === 'element' ? selectedId : null}
          selectedLineId={selKind === 'line' ? activeLine : null}
          hoveredId={hoveredEl}
          grouping={{ value: grouping, onChange: setGrouping }}
          onSelect={selectRegion}
          onSelectLine={selectLine}
          onHover={setHoveredEl}
          onToggleHidden={toggleHiddenElement}
          unassigned={{ count: unassignedLines, label: 'Unassigned' }}
          empty={unassignedLines > 0 ? 'No layout regions on this page.' : 'No regions on this page.'}
        />
      </>
    )
  }

  const shortcutGroups = [
    { title: 'Tools', rows: [
      [comboLabel(hk.toolSelect), 'Select'], [hk.toolHand ? comboLabel(hk.toolHand) : 'Space (hold)', 'Hand'],
      [comboLabel(hk.toolDraw), 'Draw with the pen'],
      [comboLabel(hk.toolErase), 'Erase'],
    ] as [string, string][] },
    { title: 'Selecting', rows: [
      ['click', 'select · again steps out'], ['+ / −', 'step out / in'],
      ['Shift+click', 'add to the set'], ['Shift+drag', 'pick lines it touches, boxes inside it'],
      [comboLabel(hk.split), 'cut: drag across, or click'], [comboLabel(hk.merge), 'merge the set'],
      ['Delete', 'delete'], ['1-9', 'pick a pen, or box the selected lines'],
    ] as [string, string][] },
    { title: 'Drawing', rows: [
      ['drag', 'draw a box with the pen class'], ['click · click', 'the same box in two clicks'],
      ['Ctrl+drag', 'draw over the selected shape, its handles hidden'],
      ['Line pen', 'click start · end · height'], ['Line polygon', 'a corner per click · first again closes'],
      ['Enter · right-click · double-click', 'finish the polygon'],
      ['Backspace', 'take the last corner back'], ['Esc', 'cancel'],
    ] as [string, string][] },
    { title: 'Reshaping', rows: [
      ['click a side', 'add a corner to a polygon'], ['right-click a corner', 'remove it'],
      ['Erase: drag', 'sweep corners away · under three the line goes'],
      ['Erase: Shift+drag', 'take checked and corrected lines too'],
      ['corner', 'resize · Ctrl skews'], ['edge', 'grow · Ctrl moves'],
      ['ring', `turn · Shift snaps ${TURN_SNAP_DEG}°`],
      [`${comboLabel(hk.lineTurnCcw)} ${comboLabel(hk.lineTurnCw)}`, `turn ${TURN_STEP_DEG}°`],
      [`${comboLabel(hk.rotateCw)} ${comboLabel(hk.rotateCcw)}`, 'turn the loupe crop a quarter'],
    ] as [string, string][] },
    { title: 'View', rows: [
      [comboLabel(hk.focusShape), 'show only the shape in hand · tap or hold'],
      ['hand', 'drag to move the page · Alt-drag or middle-drag anywhere'], ['Ctrl+wheel', 'zoom'],
      ['Shift+wheel', 'scroll left and right; with the eraser, size its brush'],
      ['Ctrl+Z · Ctrl+Shift+Z', 'undo · redo'], [comboLabel(hk.edit), 'edit mode'],
      [`${comboLabel(hk.prevPage)} · ${comboLabel(hk.nextPage)}`, 'previous · next page'],
      [`${comboLabel(hk.lineUp)} · ${comboLabel(hk.lineDown)}`, 'previous · next line'],
      [comboLabel(hk.readings), 'into the line\'s readings, and on through them'],
      [comboLabel(hk.verify), 'layout complete'], [comboLabel(hk.reocr), 're-read the focused line'], ['?', 'this sheet'],
    ] as [string, string][] },
  ]
  // Under a finger the sentence speaks of the pen and of taps, not of keys nobody has there.
  const [hand, movers, fingers] = fingerWords(fingerDraws)
  const touchSentence = !editing ? null
    : tool === 'hand' ? `drag to move the page - ${fingers} in any tool`
    : tool === 'erase' ? "sweep over a line's corners to rub them out"
    : polyDraft ? 'go on tracing or tap each corner - back at the first one closes it'
    : lineDraft ? (lineDraft.b ? 'drag away from the side to give it its height' : 'tap the other end of the side')
    : boxDraft ? 'tap the opposite corner'
    : cutArmed ? 'drag a cut across the selection, or tap to cut straight across there'
    : mergeSet.size ? `${gathered(mergeSet.size, mergeKind.current)} selected${mergeSet.size > 1 ? ' - Merge makes them one' : ''}`
    : tool !== 'draw' ? `tap to select, drag to edit - ${movers} move and zoom`
    : (drawingLines && linePenShape !== 'polygon') || drawingTurnedBox
      ? `draw one side with ${hand}, then drag out the height`
      : `draw with ${hand} - ${movers} move and zoom`
  const sentence = coarse ? touchSentence : editing
              ? tool === 'hand'
                ? 'Hand - drag to move the page; holding Space does the same in any tool'
                : tool === 'erase'
                ? 'sweep over a line\'s corners to rub them out · a line left under three goes · ⇧ takes checked lines too'
                : polyDraft
                ? polyDraft.length >= 3
                  ? 'click the first corner to close · ⌫ takes one back · Esc cancel'
                  : 'click each corner of the line · ⌫ takes one back · Esc cancel'
                : lineDraft
                ? lineDraft.b
                  ? `click to set the ${drawingLines ? 'line' : 'box'} height · Esc cancel`
                  : 'click the other end of the side · Esc cancel'
                : cutArmed
                ? 'drag a cut across the selection, or click to cut straight across there · Esc cancel'
                : mergeSet.size
                  ? `${gathered(mergeSet.size, mergeKind.current)} selected · a class key boxes them · m merges · Entf deletes · Esc clears`
                  : forcingDraw
                    ? 'drawing over the selected shape · let go of Ctrl for its handles'
                    : tool === 'draw'
                      ? 'drag to draw · Ctrl+drag draws over the selection · ⇧drag multi · Esc exit'
                      : boxesLine
                      ? 'drag to edit · a class key boxes this line · s split · Entf delete · Esc clears'
                      : 'click to select · drag to edit · ⇧click/⇧drag multi · s split · m merge · Entf delete · ⌘Z undo · Esc exit'
              : reviewMode
                ? `↑/↓ flagged lines · ${comboLabel(hk.readings)} readings · Enter edit · ⇧Enter check + next · Esc back · e edit`
                : canLineNav
                  ? '←/→ pages · ↑/↓ lines · Enter edit · ⇧Enter check + next · Esc back · e edit'
                  : '←/→ pages · Esc back · e edit'
  return (
    <>
    <EditorShell
      headerTestId="viewer-header"
      wideRail={outlines}
      style={{ ['--vkbd-h' as string]: phoneLine ? phoneTypingHeight : `${kbVisible ? kbHeight : 0}px` }}
      header={{
        left: (<>
          {page && (
            <PageInfo jobId={jobId} pageId={page.id} filename={page.filename} pageType={page.page_type} metadata={page.metadata}
                      canEdit={canEdit} canManage={canWork}
                      onChange={(next) => setPage((p) => (p ? { ...p, ...next } : p))} />
          )}
          {page && job && (
            <PageRightsChip jobId={jobId} pageId={page.id} own={page.rights_status ?? null}
                            datasetStatus={job.rights_status ?? null} canEdit={canEdit}
                            onChanged={(own) => setPage((p) => (p ? { ...p, rights_status: own } : p))} />
          )}
          {page && (
            <NoteTag note={page.note} title={page.filename} canEdit={canEdit} addable onSave={async (text) => {
              const note = await setPageNote(page.id, text)
              setPage((p) => (p ? { ...p, note } : p))
              return note
            }} />
          )}
          {page && job && canWork
            ? <TestPageSwitch compact="below-xl" on={page.is_test} onClick={toggleTestPage} data-testid="page-test-toggle" />
            : page?.is_test && <TestDataChip data-testid="page-test-chip">Test page</TestDataChip>}
          {page && <PresenceBanner entries={onPage(page.id)} />}
          {accuracy && (
            <span data-testid="page-error-rate"
                  data-cer={accuracy.cer.toFixed(4)}
                  data-wer={accuracy.wer.toFixed(4)}
                  data-lines={accuracy.lines}
                  title={`What the OCR got wrong on the ${accuracy.lines} line${
                    accuracy.lines === 1 ? '' : 's'} checked off here, against what was settled on. `
                    + 'Lines language models checked among themselves do not count.'}
                  className="flex shrink-0 items-center gap-1.5 rounded bg-raised px-2 py-0.5 text-[11px] font-medium text-ink-muted">
              CER {percent(accuracy.cer)} <span className="opacity-40">·</span> WER {percent(accuracy.wer)}
              <span className={`opacity-60 ${page && onPage(page.id).length > 0 ? 'hidden 2xl:inline' : ''}`}>{accuracy.lines} checked</span>
            </span>
          )}
          {reading && (reading.active || reading.error > 0) && (
            <span data-testid="llm-run-pill"
                  className={`flex shrink-0 items-center gap-1.5 rounded px-2 py-0.5 text-[11px] font-medium ${
                    reading.active
                      ? 'bg-accent-wash text-accent-ink'
                      : 'bg-danger/15 text-danger'
                  }`}>
              {reading.active
                ? `Reading with ${reading.models.filter((m) => m.pending + m.running > 0)
                    .map((m) => m.label).join(', ') || 'the models'}…`
                : `${reading.error} reading${reading.error === 1 ? '' : 's'} failed`}
              <button onClick={stopReading} aria-label={reading.active ? 'Stop reading this page' : 'Dismiss'}
                      title={reading.active ? 'Stop reading this page' : undefined}
                      data-testid="llm-run-pill-dismiss"
                      className="opacity-60 hover:opacity-100">×</button>
            </span>
          )}
          {reviewMode && queue && (
            <span className="flex shrink-0 items-center gap-2 rounded bg-warn/15 px-2 py-0.5 text-[11px] font-medium text-warn">
              {queuePosition === -1
                ? `${queue.total} to review`
                : `Review ${queuePosition + 1} / ${queue.total}`}
              {reviewRun ? <span data-testid="review-run">lines a run changed</span> : (
              <select
                value={maxConf}
                onChange={(e) => {
                  const next = Number(e.target.value)
                  setReviewConf(next)
                  navigate(`/jobs/${jobId}/pages/${pageId}?review=${next}`, { replace: true })
                }}
                title="Confidence threshold"
                className="cursor-pointer bg-transparent text-[11px] text-warn"
              >
                {REVIEW_THRESHOLDS.map((t) => (
                  <option key={t} value={t}>
                    under {Math.round(t * 100)}%
                  </option>
                ))}
              </select>
              )}
              <Link to={`/jobs/${jobId}/pages/${pageId}`} className="underline underline-offset-2">
                exit
              </Link>
            </span>
          )}
        </>),
        actions: (<>
            {/* What the scan shows, which a phone reading the lines alone has no scan for. */}
            {!textOnly && <ButtonGroup aria-label="Show on the scan">
              {editing ? (
                <>
                  <GroupButton on={layoutShown} onClick={() => toggleClasses(layoutClassNames)}>Layout</GroupButton>
                  <GroupButton on={!hidden.has(LINE_CLASS)} onClick={() => toggleHidden(LINE_CLASS)}>Lines</GroupButton>
                </>
              ) : (
                <>
                  <GroupButton on={showLayout} onClick={() => setShowLayout((v) => !v)}>Layout</GroupButton>
                  <GroupButton on={showLinePolys} onClick={toggleLinePolys}>Lines</GroupButton>
                </>
              )}
              <GroupButton on={showFill} title="Tint the shapes on the scan"
                           onClick={() => setShowFill((v) => !v)}>Fill</GroupButton>
              <GroupButton on={showLabels} onClick={() => setShowLabels((v) => !v)}>Labels</GroupButton>
              <GroupButton on={showConfidence && !editing} disabled={editing}
                           title={editing ? 'Not shown while editing' : undefined}
                           onClick={() => setShowConfidence((v) => !v)}>Confidence</GroupButton>
              <GroupButton on={showOrder} onClick={() => setShowOrder((v) => !v)}>Order</GroupButton>
            </ButtonGroup>}
            {canEditShape && page && (
              <>
                {!textOnly && <BarDivider />}
                {canWork && (
                  <RunMenu
                    pageId={page.id}
                    jobId={jobId}
                    llmModelIds={job?.llm_model_ids ?? []}
                    canDiscardChecked={canManage}
                    busy={runningJob}
                    onRun={runPhase}
                    onReadPage={() => setReadOpen(true)}
                    onRemoveReadings={() => setRemoveOpen(true)}
                    onError={setError}
                  />
                )}
                {!textOnly && <ButtonGroup aria-label="Turn the scan">
                  {([[-90, 'anticlockwise'], [90, 'clockwise']] as const).map(([degrees, way]) => (
                    <GroupButton
                      key={degrees}
                      data-testid="turn-page"
                      data-degrees={degrees}
                      disabled={runningJob}
                      aria-label={`Turn the scan ${way}`}
                      title={`Turn the scan ${way} - it and everything drawn on it, for good`}
                      onClick={() => turnScan(degrees)}
                    >
                      <RotateIcon way={way} />
                    </GroupButton>
                  ))}
                </ButtonGroup>}
              </>
            )}
            {!phone && <BarDivider />}
            {canEdit && !phone && (
              // With no keys there is nothing to show - but taking the control away with
              // them leaves the keyboard with no way back from the page that wants it,
              // so it stays and points at the one place that can fill it.
              <Button
                variant="ghost"
                size="xs"
                aria-pressed={hasKeys && keyboardMode !== 'hide'}
                aria-label={`Keys ${hasKeys ? keyboardMode : 'none'}`}
                onClick={hasKeys ? cycleKeyboardMode : () => navigate('/settings?section=characters')}
                title={hasKeys
                  ? 'Virtual keyboard: auto shows it while editing a line'
                  : 'The character keyboard has no keys yet - pick them in Settings'}
                className={hasKeys && keyboardMode !== 'hide' ? 'text-accent-ink' : ''}
              >
                <KeyboardIcon /> <span className="opacity-70">{hasKeys ? keyboardMode : 'none'}</span>
              </Button>
            )}
            {!textOnly && <Button
              variant="ghost"
              size="icon"
              aria-pressed={ocrFrac <= 0.03}
              onClick={toggleEnlarge}
              title={ocrFrac <= 0.03 ? 'Show the OCR panel' : 'Enlarge - collapse the OCR panel'}
            >
              <PanelIcon collapsed={ocrFrac <= 0.03} />
            </Button>}
            {/* Left out on a phone, where the editor has no room. */}
            {canEditShape && !phone && (
              <ButtonGroup aria-label="Mode">
                <GroupButton on={!editing} onClick={() => setEditing(false)} title="Look and read - Esc">
                  View
                </GroupButton>
                <GroupButton on={editing} onClick={() => setEditing((v) => !v)} title="Edit boxes and lines - e" strong>
                  {/* Below xl the bar has no room for the hint; the footer and the title still give the key (#175). */}
                  Edit <span className="hidden xl:inline [&_svg]:size-3"><PenIcon /></span> <span className="hidden opacity-60 xl:inline pointer-coarse:hidden">e</span>
                </GroupButton>
              </ButtonGroup>
            )}
        </>),
      }}
      rail={editing && !phone ? classRail() : null}
      canvas={phone && editing ? (
        <div data-testid="phone-edit-note" className="m-auto max-w-xs p-6 text-center">
          <p className="text-sm font-medium">Editing boxes and lines needs a larger screen</p>
          <p className="mb-4 mt-1 text-sm text-ink-muted">
            Open this page on a tablet or a computer to draw. Here you can read, correct and check the text.
          </p>
          <Button onClick={() => setEditing(false)}>Back to the text</Button>
        </div>
      ) : <>
      {phoneLine && <PhoneTyping key={phoneLine.id} line={phoneLine} keys={phoneKeys} foot={phoneFoot} onInsert={insertChar} />}
      {error && <p role="alert" className="mx-3 mt-3 shrink-0 text-sm text-danger">{error}</p>}
      {conflict && (
        <div className="mx-3 mt-3 shrink-0">
          <LineConflict conflict={conflict} busy={resolving} onKeepTheirs={keepTheirs} onUseMine={overwriteWithMine} />
        </div>
      )}
      {removeOpen && page && (
        <RemoveReadingsDialog jobId={jobId} page={{ id: page.id, name: page.filename }}
                              onClose={() => setRemoveOpen(false)} onRemoved={() => void reloadPage()}
                              onError={setError} />
      )}
      {readOpen && page && job && (
        /* The dataset's own dialog, scoped to this page: it already does model choice, the
           prompt, the agreement settings and a per-page price, so the viewer needs no
           second version of any of it. */
        <LlmReadDialog
          jobId={jobId}
          pageIds={[page.id]}
          pageCount={job.pages_live}
          selected={job.llm_model_ids ?? []}
          consensusMin={job.llm_consensus_min ?? 2}
          autocheck={job.llm_autocheck ?? false}
          consensusWithOcr={job.llm_consensus_with_ocr ?? false}
          prompt={job.llm_prompt ?? ''}
          keptInHouse={!job.data_use.external_llm}
          onClose={() => setReadOpen(false)}
          onStarted={() => {
            getJob(jobId).then(setJob).catch(() => undefined)
            getLlmReadStatus(jobId, [page.id]).then(setReading).catch(() => undefined)
          }}
          onError={setError}
        />
      )}
      {(canLineNav || editing) && !textOnly && (
        <LineLoupe
          line={loupeLine}
          plan={loupeLine && page?.height ? cropPlan(loupeLine.polygon, aspect, loupeLine.orientation, page.height, loupeLine.cut) : null}
          targetHeight={ocrModel?.target_height ?? null}
          maxWidth={ocrModel?.max_width ?? null}
          editing={editing}
          showConfidence={showConfidence}
          orientation={loupeLine ? lineOrient(loupeLine) : 0}
          onRotate={(dir) => rotateLine(loupeLine, dir)}
          height={loupeH}
          onResize={beginLoupeResize}
          onHeight={setLoupeH}
        />
      )}
      {kbVisible && kbSnap && (
        <div data-testid="keyboard-dock-target" style={{ width: kbBox.width, height: kbBox.height }}
             className="pointer-events-none absolute bottom-3 left-1/2 z-20 flex -translate-x-1/2 items-center justify-center rounded border-2 border-dashed border-accent bg-accent-wash/60 text-xs font-medium text-accent-ink">
          Dock here
        </div>
      )}
      {kbVisible && (
        <div
          ref={kbRef}
          data-testid="virtual-keyboard"
          // Anywhere on the board, not only on a key: a press that misses one must not take
          // the focus, or the edit closes and saves.
          onMouseDown={(e) => e.preventDefault()}
          onPointerDown={(e) => { if (e.pointerType !== 'mouse') e.preventDefault() }}
          // A width, not a ceiling: the keys are fewer than the canvas is wide, so a cap
          // they never reach would leave the board the same size whatever it was set to.
          style={{ width: `${kbSize.span * 100}%`, maxWidth: '98%', ...kbFloat }}
          className={`absolute z-30 flex flex-wrap justify-center gap-1 p-1.5 shadow-lg transition-opacity ${
            kbFloat ? '' : 'bottom-3 left-1/2 -translate-x-1/2'
          } ${
            editingId === null ? 'opacity-50' : ''
          } ${boxChrome}`}
        >
          {canEdit && (
            <span
              ref={kbGrip}
              onPointerDown={beginKeyboardResize}
              onDoubleClick={() => setKbSize({ span: 0.92, key: 28 })}
              data-testid="keyboard-grip"
              role="separator"
              aria-label="Resize the keyboard"
              title="Drag: sideways for width, up and down for key size · double-click to reset"
              className="absolute -left-1 -top-1 h-3 w-3 cursor-nwse-resize rounded-sm border border-line-strong bg-white"
            />
          )}
          {canEdit && (
            <span
              ref={kbHandle}
              onPointerDown={beginKeyboardMove}
              onDoubleClick={() => setKbPlace(null)}
              data-testid="keyboard-move"
              role="button"
              aria-label="Move the keyboard"
              title="Drag to move · double-click to put it back above the footer"
              className="absolute -top-1.5 left-1/2 h-3 w-12 -translate-x-1/2 cursor-move rounded-full border border-line-strong bg-white"
            />
          )}
          {canEdit && kbPlace && (
            <button type="button" data-testid="keyboard-dock" onClick={() => setKbPlace(null)}
                    title="Put the keyboard back above the footer"
                    className="absolute -top-2.5 left-[calc(50%+2.25rem)] rounded-full border border-line-strong bg-surface px-1.5 text-[10px] font-medium leading-4 text-ink-muted hover:border-accent hover:text-accent-ink">
              Dock
            </button>
          )}
          {palette.map((c, i) => (
            <button
              key={i}
              type="button"
              onPointerDown={(e) => {
                e.preventDefault()
                insertChar(c)
              }}
              title={`Insert ${c}`}
              style={{ height: kbSize.key, minWidth: kbSize.key,
                       fontSize: Math.max(10, Math.round(kbSize.key * 0.5)) }}
              className="flex items-center justify-center rounded border border-line px-1 font-ocr leading-none hover:border-accent hover:bg-accent-wash"
            >
              {c}
            </button>
          ))}
        </div>
      )}
      <div className="flex min-h-0 flex-1 gap-2 p-3 phone:p-0" style={{ paddingBottom: `calc(var(--vkbd-h) + ${phone ? '0rem' : '0.75rem'})` }}>
      <div ref={contentRef} className="relative min-w-0 flex-1 overflow-hidden">
        {page && stage !== 'enter' && !textOnly && (
          <Splitter
            ref={divider}
            orientation="vertical"
            onPointerDown={beginDivider}
            onDoubleClick={() => setOcrFracState(0.5)}
            onKeyDown={(e) => {
              if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
              e.preventDefault()
              e.stopPropagation() // the arrows turn the page everywhere else
              setOcrFracState((f) => clampOcrFrac(f + (e.key === 'ArrowLeft' ? 0.02 : -0.02)))
            }}
            title="Drag to resize · double-click to reset"
            data-testid="pane-divider"
            aria-label="Width of the OCR panel"
            aria-valuemin={Math.round(OCR_FRAC.least * 100)}
            aria-valuemax={Math.round(OCR_FRAC.most * 100)}
            aria-valuenow={Math.round(ocrFrac * 100)}
            aria-controls="ocr-panel"
            className="absolute top-0 z-20 h-full -translate-x-1/2"
            style={{ left: `${(1 - ocrFrac) * 100}%` }}
          />
        )}
        <div
          className={`flex h-full transition-transform duration-300 ease-out ${textOnly ? 'w-full' : 'w-[150%]'}`}
          style={textOnly ? undefined : { transform: stripTransform, willChange: 'transform' }}
        >
          <section className={`h-full w-1/3 shrink-0 pr-1.5 ${textOnly ? 'hidden' : ''}`}>
            <div
              ref={plainPane}
              data-testid="scan-pane"
              onPointerDown={onPanStart}
              onPointerMove={onPanMove}
              onPointerUp={onPanEnd}
              onPointerCancel={onPanEnd}
              onDoubleClick={resetOnDoubleClick}
              style={{ WebkitTouchCallout: 'none' }}
              className={scanPane}
            >
              <div ref={plainRefs.host} className="absolute inset-0" />
              <div ref={plainRefs.box} className={overlayBoxClass} />
            </div>
          </section>
          <section
            style={{ width: `${(1 - ocrFrac) * (200 / 3)}%` }}
            className={`h-full shrink-0 px-1.5 transition-opacity duration-300 ease-out ${
              stage === 'enter' ? 'opacity-0' : 'opacity-100'
            } ${textOnly ? 'hidden' : ''}`}
          >
            <div
              ref={overlayPane}
              data-testid="overlay-pane"
              {...fingerProps}
              onPointerDown={onOverlayPanePointerDown}
              onPointerMove={onPanMove}
              onPointerUp={onPanEnd}
              onPointerCancel={onPanEnd}
              onDoubleClick={resetOnDoubleClick}
              style={{ WebkitTouchCallout: 'none' }}
              className={scanPane}
            >
              <div ref={overlayRefs.host} className="absolute inset-0" />
              {focusing && <FocusNote combo={hk.focusShape} onClose={() => setFocusing(false)} />}
              {/* Pinned to the pane rather than to the scan: the scan is drawn on a canvas
                  now, and a button riding it would be off-screen at any real zoom. On a touch
                  screen it keeps clear of the divider's grip, which reaches over this edge. */}
              {page && (
                <CopyImageButton
                  url={renditionUrl(page.id, 'screen', page.rotation)}
                  onError={setError}
                  className="absolute right-1.5 top-1.5 z-20 pointer-coarse:right-4"
                />
              )}
              {/* The double-click is heard here and not on the edit layer inside: the pen's
                  presses are captured on this box, and a captured press sends its click and
                  dblclick to the element that captured it, never to what lies within. */}
              <div
                ref={overlayBoxRef}
                data-testid="overlay-box"
                className={overlayBoxClass}
                onDoubleClick={editing && polyDraft ? () => finishPolyDraft(true) : undefined}
              >
                {page && (
                  <>
                  {editing ? (
                    editLayer()
                  ) : (
                    <>
                      {showLayout && (
                        <>
                          <div className="absolute inset-0" style={{ opacity: inElement ? 0.15 : 1 }}>
                            {contextRects}
                            {showLabels && contextLabels}
                          </div>
                          {highlightRects()}
                          {highlightLabel()}
                        </>
                      )}
                      {showLines && overlayPolys(pageLines, 'lp')}
                      {inElement && overlayPolys(selectedLines, 'el')}
                      {cropRegion()}
                    </>
                  )}
                  {showOrder && !focusing && (
                    <OrderOverlay width={page.width} height={page.height} centers={orderCenters} />
                  )}
                  </>
                )}
              </div>
            </div>
          </section>
          <section id="ocr-panel" style={{ width: textOnly ? '100%' : `${ocrFrac * (200 / 3)}%` }}
                   className={`h-full shrink-0 ${textOnly ? '' : 'pl-1.5'}`}>
            {!inElement ? (
              <div className={`flex h-full flex-col overflow-hidden p-3 phone:rounded-none phone:border-0 phone:px-2 phone:py-1 ${boxChrome}`}>
                {page && job && (
                  <PageReview pageId={page.id} review={page.review} keying={page.keying} me={user ?? ''}
                              assignees={page.keying?.keyers ?? (pageAssignee ? [pageAssignee] : [])}
                              canReview={canCheck} unchecked={uncheckedLines} unticked={untickedLines}
                              onChange={(review) => {
                                setPage((p) => (p ? { ...p, review } : p))
                                // A keyer's hand-in may have the keyings compared, which writes the lines.
                                if (page.keying) void reloadPage()
                              }} onError={setError} />
                )}
                <div className="mb-1.5 flex shrink-0 items-center justify-between gap-2">
                  <span className="text-[11px] font-medium text-ink-muted">
                    {reviewMode ? `Flagged here (${reviewLines.length})` : `All lines (${pageLines.length})`}
                  </span>
                  {textOnly && pageLines.length > 0 && (
                    <Button size="xs" className="ml-auto" onClick={() => setSheetFor('page')}>Whole page</Button>
                  )}
                  {!reviewMode && (
                    <Select
                      size="xs"
                      value={lineSort}
                      onChange={(e) => setLineSort(e.target.value as typeof lineSort)}
                      title="Sort the lines"
                      className="cursor-pointer text-ink-muted"
                    >
                      <option value="reading">Reading order</option>
                      <option value="line">Lowest line conf.</option>
                      <option value="min">Entry min conf.</option>
                      <option value="avg">Entry avg conf.</option>
                    </Select>
                  )}
                </div>
                {reviewMode && reviewLines.length === 0 && (
                  <p className="text-sm text-ink-muted">Nothing flagged on this page.</p>
                )}
                {!reviewMode && pageLines.length === 0 && (
                  <p className="shrink-0 text-sm text-ink-muted">No lines yet.</p>
                )}
                {textOnly && page && pageLines.length === 0 && (
                  <WholePage key={page.id} page={page} className="mt-1.5 min-h-0 flex-1" />
                )}

                {/* Readings that matched no line get a scroller of their own, so one of them
                    and the line it belongs to can be on screen together however long the
                    page is - dragging across two hundred rows meant scrolling to the top to
                    pick one up and to the bottom to put it down. */}
                {page?.reference && <div className="shrink-0"><PageReference reference={page.reference} /></div>}
                {/* The row answers to this panel's width, not the window's: the splitter
                    moves one without the other, and a rail of badges as wide as the
                    reading is what a narrow panel gets otherwise. Written out rather than
                    Tailwind's `@container`, whose class is `.\@container` and comes out of
                    the CSS minifier as a bare `@container` at-rule that matches nothing -
                    it works in dev and silently does not in a build. */}
                <div className={`[container-type:inline-size] min-h-0 flex-1 ${
                  textOnly && pageLines.length === 0 && unmatchedReadings.length === 0 ? 'hidden' : ''}`}>
                {unmatchedReadings.length > 0 ? (
                  <div ref={listRef} className="flex h-full flex-col">
                    {/* As much room as they need, up to the share the divider gives them:
                        two readings should not hold a third of the panel open. */}
                    <div data-testid="unmatched-pane"
                         style={readingsOpen ? { maxHeight: `${readingsFrac * 100}%` } : undefined}
                         className="min-h-0 shrink-0 overflow-y-auto pr-1">
                      <UnmatchedReadings
                        readings={unmatchedReadings}
                        open={readingsOpen}
                        onToggle={() => foldReadings(readingsOpen)}
                        armed={armed}
                        canEdit={canEdit}
                        onArm={arm}
                      />
                    </div>
                    {readingsOpen && <Splitter
                      orientation="horizontal"
                      onPointerDown={beginReadingsDivider}
                      onDoubleClick={() => setReadingsFracState(0.35)}
                      onKeyDown={(e) => {
                        if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return
                        e.preventDefault()
                        e.stopPropagation() // the arrows turn the page everywhere else
                        setReadingsFracState((f) => clampReadingsFrac(f + (e.key === 'ArrowUp' ? -0.02 : 0.02)))
                      }}
                      data-testid="readings-divider"
                      aria-label="Height of the unmatched readings"
                      aria-valuemin={Math.round(READINGS_FRAC.least * 100)}
                      aria-valuemax={Math.round(READINGS_FRAC.most * 100)}
                      aria-valuenow={Math.round(readingsFrac * 100)}
                      aria-controls="lines-pane"
                      title="Drag to give the readings more or less room · double-click to reset"
                    />}
                    <div id="lines-pane" data-testid="lines-pane" className="min-h-0 flex-1 overflow-y-auto pr-1">
                      {(reviewMode ? reviewLines : sortedPageLines).map(lineBlock)}
                    </div>
                  </div>
                ) : (
                  <div className="h-full overflow-y-auto pr-1">
                    {(reviewMode ? reviewLines : sortedPageLines).map(lineBlock)}
                  </div>
                )}
                </div>
              </div>
            ) : (
              selected && (
                <div className={`${panelBox} p-3`}>
                  <div className="mb-2 flex items-center justify-between">
                    <label className="flex cursor-pointer items-center gap-1.5">
                      <input
                        type="checkbox"
                        checked={selected.checked}
                        disabled={!canCheck}
                        onChange={(e) => toggleElementChecked(selected, e.target.checked)}
                        title={canCheck ? 'Mark entry and all its lines checked'
                          : selected.checked ? 'Checked' : 'Waiting for an Editor to check it'}
                        className="cursor-pointer accent-accent disabled:cursor-default"
                      />
                      <span
                        data-testid="selected-class"
                        className="block w-fit rounded px-1.5 py-0.5 text-[11px] font-medium"
                        style={{ color: classInk(selected.class_name), backgroundColor: classColor(selected.class_name) }}
                      >
                        {selected.class_name}
                      </span>
                    </label>
                    <Segmented
                      value={sortMode}
                      onChange={setSortMode}
                      options={[
                        { value: 'reading', label: 'Reading order' },
                        { value: 'confidence', label: 'Lowest conf.' },
                      ]}
                    />
                  </div>
                  {listLines.length === 0 && (
                    <p className="text-sm text-ink-muted">No lines yet.</p>
                  )}
                  {/* The same container as the page's list, so its rows shed the same. */}
                  <div className="[container-type:inline-size]">{listLines.map(lineBlock)}</div>
                </div>
              )
            )}
          </section>
        </div>
      </div>
      {readings?.pinned && (
        <div data-testid="line-readings-backdrop" className="fixed inset-0 z-30" onClick={() => setReadings(null)} />
      )}
      {readings && (
        <div className={`${readings.pinned ? '' : 'pointer-events-none'} fixed z-40`}
             style={{ top: readings.top, right: readings.right }}>
          <LineReadings readings={readings.rows} withOcr={job?.llm_consensus_with_ocr ?? false}
                        onRemove={readings.pinned && readings.removable ? (reading) => {
                          setReadings(null)
                          if (reading.candidateId !== undefined) void deleteReading(reading.candidateId)
                        } : undefined} />
        </div>
      )}
      </div>
      {!page && !error && <p className="p-3 text-sm text-ink-muted">Loading…</p>}
      </>}
      status={
        <StatusBar
          zoom={textOnly ? null : {
            out: () => setScale(scaleRef.current / 1.25),
            in: () => setScale(scaleRef.current * 1.25),
            reset: () => setScale(1),
            readoutRef,
          }}
          pager={phone && (
            <div className="flex items-center gap-1">
              <Button variant="ghost" size="icon" aria-label="Previous page" disabled={!beside(-1)}
                      onClick={() => gotoPage(-1)}><ChevronIcon dir="left" /></Button>
              <span data-testid="page-at" className="tabular-nums">
                Page {page ? page.idx + 1 : '-'}{job ? ` of ${job.pages_live}` : ''}
              </span>
              <Button variant="ghost" size="icon" aria-label="Next page" disabled={!beside(1)}
                      onClick={() => gotoPage(1)}><ChevronIcon dir="right" /></Button>
            </div>
          )}
          sentence={sentence}
          notice={erasedNotice}
          keys="Ctrl+Z undo · Ctrl+Shift+Z redo · Alt/middle-drag pans · Ctrl+wheel zooms · Shift+wheel scrolls left/right"
          onShortcuts={() => setSheetOpen(true)}
          provenance={page?.provenance && <ModelProvenance provenance={page.provenance} />}
        />
      }
    />
    {sheetOpen && <ShortcutSheet groups={shortcutGroups} onClose={() => setSheetOpen(false)} />}
    {sheetFor === 'page' && page && (
      <ScanSheet page={page} title={`Page ${page.idx + 1}`} onClose={() => setSheetFor(null)} />
    )}
    {sheetFor !== null && page && (() => {
      const i = pageLines.findIndex((l) => l.id === sheetFor)
      if (i === -1) return null
      const line = pageLines[i]
      return (
        <ScanSheet page={page} line={line.polygon} title={line.corrected_text ?? line.text ?? ''}
                   above={pageLines[i - 1]?.polygon} below={pageLines[i + 1]?.polygon}
                   onClose={() => setSheetFor(null)} />
      )
    })()}
    </>
  )
}
