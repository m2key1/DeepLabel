import type { DatasetDecode, GroupJobsPatch, LayoutShape, LineMode, LineOutline, ModelTask } from '../../api'

export const KEEP = 'keep'
export const TASK_DEFAULT = 'default'

export const GROUP_SETTING_TASKS: { task: ModelTask; label: string; field: keyof GroupJobsPatch }[] = [
  { task: 'layout', label: 'Layout detection', field: 'model_layout_id' },
  { task: 'lines', label: 'Line segmentation', field: 'model_lines_id' },
  { task: 'ocr', label: 'OCR', field: 'model_ocr_id' },
]

export interface GroupSettingsInput {
  picks: Record<ModelTask, string>
  decode: DatasetDecode | typeof KEEP
  shape: LayoutShape | typeof KEEP
  lineOutline: LineOutline | typeof KEEP
  pinReaders: boolean
  readWith: number[]
  pinPhases: boolean
  layout: boolean
  lines: boolean
  ocr: boolean
  lineMode: LineMode
}

export function buildGroupJobsPatch(input: GroupSettingsInput): GroupJobsPatch {
  const body: GroupJobsPatch = {}
  for (const { task, field } of GROUP_SETTING_TASKS) {
    if (input.picks[task] === KEEP) continue
    Object.assign(body, {
      [field]: input.picks[task] === TASK_DEFAULT ? null : Number(input.picks[task]),
    })
  }
  if (input.decode !== KEEP) body.ocr_decode = input.decode
  if (input.shape !== KEEP) body.layout_shape = input.shape
  if (input.lineOutline !== KEEP) body.line_shape = input.lineOutline
  if (input.pinReaders) body.llm_model_ids = input.readWith
  if (input.pinPhases) {
    body.run_layout = input.layout
    body.run_lines = input.lines
    body.run_ocr = input.lines && input.ocr
    body.line_mode = input.layout ? input.lineMode : 'per_page'
  }
  return body
}
