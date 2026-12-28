import { describe, expect, it } from 'vitest'
import { coalescedPointers, isDrawPointer, isPanPointer, isPenEraser, mergeModifiers } from './pointerInput'

describe('pointerInput (#84 iPad pencil & palm rejection)', () => {
  it('lets pen and primary mouse draw, while touch never draws (palm rejection)', () => {
    expect(isDrawPointer({ pointerType: 'pen', button: 0, altKey: false }, false)).toBe(true)
    expect(isDrawPointer({ pointerType: 'pen', button: -1, altKey: false }, false)).toBe(true)
    expect(isDrawPointer({ pointerType: 'mouse', button: 0, altKey: false }, false)).toBe(true)
    expect(isDrawPointer({ pointerType: 'mouse', button: 2, altKey: false }, false)).toBe(false)
    expect(isDrawPointer({ pointerType: 'touch', button: 0, altKey: false }, false)).toBe(false)
    // With the Finger switch on a finger draws too, but not with the hand tool.
    expect(isDrawPointer({ pointerType: 'touch', button: 0, altKey: false }, false, true)).toBe(true)
    expect(isDrawPointer({ pointerType: 'touch', button: 0, altKey: false }, true, true)).toBe(false)
    // Hand tool or Alt suppresses drawing for all pointers.
    expect(isDrawPointer({ pointerType: 'pen', button: 0, altKey: false }, true)).toBe(false)
    expect(isDrawPointer({ pointerType: 'pen', button: 0, altKey: true }, false)).toBe(false)
  })

  it('always routes touch to pan/pinch, and only routes pen to pan when hand tool is active', () => {
    expect(isPanPointer({ pointerType: 'touch', button: 0, altKey: false }, false)).toBe(true)
    expect(isPanPointer({ pointerType: 'pen', button: 0, altKey: false }, false)).toBe(false)
    expect(isPanPointer({ pointerType: 'pen', button: 0, altKey: false }, true)).toBe(true)
    expect(isPanPointer({ pointerType: 'mouse', button: 1, altKey: false }, false)).toBe(true)
    expect(isPanPointer({ pointerType: 'mouse', button: 0, altKey: true }, false)).toBe(true)
    expect(isPanPointer({ pointerType: 'mouse', button: 0, altKey: false }, false)).toBe(false)
    expect(isPanPointer({ pointerType: 'mouse', button: 0, altKey: false }, true)).toBe(true)
  })

  it('detects stylus eraser end and combines keyboard modifiers with touch toggles', () => {
    expect(isPenEraser({ pointerType: 'pen', button: 5, buttons: 0 })).toBe(true)
    expect(isPenEraser({ pointerType: 'pen', button: 0, buttons: 32 })).toBe(true)
    expect(isPenEraser({ pointerType: 'mouse', button: 5, buttons: 32 })).toBe(false)

    expect(mergeModifiers({ shiftKey: false, ctrlKey: false, metaKey: false }, { snap: true, free: false }))
      .toEqual({ shift: true, ctrl: false })
    expect(mergeModifiers({ shiftKey: false, ctrlKey: false, metaKey: false }, { snap: false, free: true }))
      .toEqual({ shift: false, ctrl: true })
    expect(mergeModifiers({ shiftKey: true, ctrlKey: false, metaKey: true }, { snap: false, free: false }))
      .toEqual({ shift: true, ctrl: true })
  })

  it('unwraps getCoalescedEvents when present and falls back to the event itself', () => {
    const a = { clientX: 10, clientY: 20 }
    const b = { clientX: 15, clientY: 25 }
    const withCoalesced = { clientX: 15, clientY: 25, getCoalescedEvents: () => [a, b] }
    expect(coalescedPointers(withCoalesced)).toEqual([a, b])

    const emptyCoalesced = { clientX: 12, clientY: 22, getCoalescedEvents: () => [] }
    expect(coalescedPointers(emptyCoalesced)).toEqual([emptyCoalesced])

    const plain = { clientX: 30, clientY: 40 }
    expect(coalescedPointers(plain)).toEqual([plain])
  })
})
