import { describe, expect, it, vi } from 'vitest'
import { uploadPages } from '../../api'
import { buildGroupJobsPatch } from './groupSettingsPatch'
import { visibleSelectionState } from '../../pages/jobSelection'

describe('uploadForm non-JSON 2xx resilience (#185)', () => {
  it('rejects cleanly when a 200 proxy response returns non-JSON HTML instead of leaving promise pending', async () => {
    class FakeXHR {
      status = 200
      responseText = '<html>502 Gateway</html>'
      upload = { onprogress: null as ((e: ProgressEvent) => void) | null }
      onload: (() => void) | null = null
      onerror: (() => void) | null = null
      open() {}
      send() {
        queueMicrotask(() => this.onload?.())
      }
    }
    vi.stubGlobal('XMLHttpRequest', FakeXHR)
    try {
      const outcome = await Promise.race([
        uploadPages('j1', [new File(['x'], 'a.png')], () => {}).then(
          () => 'resolved',
          (err: Error) => `rejected:${err.message}`,
        ),
        new Promise<string>((r) => setTimeout(() => r('hung'), 200)),
      ])
      expect(outcome).toMatch(/^rejected:/)
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe('buildGroupJobsPatch derived phase values (#185)', () => {
  it('sends derived ocr=false and line_mode=per_page when layout and lines are unchecked', () => {
    const patch = buildGroupJobsPatch({
      picks: { layout: 'keep', lines: 'keep', ocr: 'keep' },
      decode: 'keep',
      shape: 'keep',
      lineOutline: 'keep',
      pinReaders: false,
      readWith: [],
      pinPhases: true,
      layout: false,
      lines: false,
      ocr: true,
      lineMode: 'per_crop',
    })
    expect(patch).toEqual({
      run_layout: false,
      run_lines: false,
      run_ocr: false,
      line_mode: 'per_page',
    })
  })
})

describe('visibleSelectionState across filtered pages (#185)', () => {
  it('counts only visible pages so hidden selections do not make select-all appear checked', () => {
    const visible = [{ id: 1 }, { id: 2 }]
    const selected = new Set([99, 100])
    expect(visibleSelectionState(visible, selected)).toEqual({
      allSelected: false,
      indeterminate: false,
    })

    expect(visibleSelectionState(visible, new Set([1, 99]))).toEqual({
      allSelected: false,
      indeterminate: true,
    })

    expect(visibleSelectionState(visible, new Set([1, 2, 99]))).toEqual({
      allSelected: true,
      indeterminate: false,
    })
  })
})
