export interface PointerLike {
  pointerType?: string
  button?: number
  buttons?: number
  altKey?: boolean
}

export interface ModifierLike {
  shiftKey?: boolean
  ctrlKey?: boolean
  metaKey?: boolean
}

export interface TouchModifierToggles {
  /** Replaces Shift for multi-select / lasso / angle-snap without a hardware keyboard. */
  multi?: boolean
  /** Replaces Ctrl / Meta for free corner/edge reshaping or forced draw over a selection. */
  free?: boolean
  /** Replaces Shift for angle snapping when rotating. */
  snap?: boolean
}

/** Whether a pointer press should drive drawing, selection, erasing or handle dragging.
 *  Fingers/palm (`touch`) never draw - they always pan and pinch-zoom on the scan surface.
 *  Apple Pencil (`pen`) and primary mouse button draw unless Hand tool or Alt is held. */
export function isDrawPointer(e: PointerLike, handHeld: boolean): boolean {
  if (handHeld || e.altKey) return false
  if (e.pointerType === 'touch') return false
  if (e.pointerType === 'pen') {
    return e.button === undefined || e.button === 0 || e.button === -1 || isPenEraser(e)
  }
  return (e.button ?? 0) === 0
}

/** Whether a pointer press should pan (or pinch-zoom with two fingers) the scan surface.
 *  Touch ALWAYS pans/pinches; pen only pans when Hand tool (`grab`) or Alt is active, so
 *  pencil strokes are never stolen by pan. */
export function isPanPointer(e: PointerLike, grab: boolean): boolean {
  if (e.pointerType === 'touch') return true
  if (e.pointerType === 'pen') {
    return Boolean(e.altKey || (grab && (e.button === undefined || e.button === 0 || e.button === -1)))
  }
  return e.button === 1 || Boolean(e.altKey) || (grab && (e.button ?? 0) === 0)
}

/** Whether a stylus pressed its eraser end / eraser barrel button (Pointer Events button 5 / bit 32). */
export function isPenEraser(e: PointerLike): boolean {
  return e.pointerType === 'pen' && (e.button === 5 || Boolean((e.buttons ?? 0) & 32))
}

/** Combine hardware keyboard modifiers with on-screen touch toggles so no editor operation
 *  depends on a physical keyboard. */
export function mergeModifiers(e: ModifierLike, toggles: TouchModifierToggles): { shift: boolean; ctrl: boolean } {
  return {
    shift: Boolean(e.shiftKey || toggles.multi || toggles.snap),
    ctrl: Boolean(e.ctrlKey || e.metaKey || toggles.free),
  }
}

export interface CoalescablePointer {
  clientX: number
  clientY: number
  getCoalescedEvents?: () => readonly { clientX: number; clientY: number }[]
}

/** Return high-frequency coalesced pointer samples (e.g. 120-240 Hz Apple Pencil)
 *  when the browser provides them, falling back to the single move event. */
export function coalescedPointers<T extends CoalescablePointer>(e: T): readonly { clientX: number; clientY: number }[] {
  const list = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : null
  return list && list.length > 0 ? list : [e]
}
