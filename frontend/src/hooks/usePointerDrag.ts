import { useCallback, useEffect, useMemo, useRef } from 'react'
import type { RefObject } from 'react'
import { inNextFrame, runWaitingWork } from './nextFrame'

export interface DragHandlers {
  onMove: (e: PointerEvent) => void
  onEnd: (e: PointerEvent) => void
  /** `dropped` when the gesture was never meant, rather than cut short. */
  onCancel?: (dropped: boolean) => void
}

interface Press {
  pointerId: number
  pointerType: string
  clientX: number
  clientY: number
}

// One drag at a time, captured on a stable surface: once a pointer is captured its
// move and up events keep arriving there even when it leaves the element, the pane or
// the window, so no listener has to live on `window` and no mouseleave can strand a
// drag halfway. Mouse, pen and touch all arrive as the same pointer events.
//
// `surface` is the element that captures - the overlay or canvas the shapes sit on,
// never the handle that was pressed, because a handle can be re-rendered away while
// the drag runs and would take its capture with it. `fingerSlop` is how far a finger may
// roll before it moves anything, for a surface where a tap means something too.
export function usePointerDrag(surface: RefObject<(Element & GlobalEventHandlers) | null>, fingerSlop = 0) {
  const release = useRef<((dropped: boolean) => void) | null>(null)

  const cancel = useCallback((dropped = false) => {
    const stop = release.current
    if (!stop) return false
    stop(dropped)
    return true
  }, [])

  const isDragging = useCallback(() => release.current !== null, [])

  const begin = useCallback(
    (e: Press, handlers: DragHandlers) => {
      release.current?.(false)
      const el = surface.current
      if (!el) return
      const { pointerId, clientX, clientY } = e
      let live = true
      let resting = e.pointerType === 'touch'
      const detach = () => {
        live = false
        release.current = null
        el.removeEventListener('pointermove', onMove)
        el.removeEventListener('pointerup', onUp)
        el.removeEventListener('pointercancel', onCancel)
        if (el.hasPointerCapture(pointerId)) el.releasePointerCapture(pointerId)
      }
      const onMove = (ev: PointerEvent) => {
        if (ev.pointerId !== pointerId) return
        if (resting && Math.hypot(ev.clientX - clientX, ev.clientY - clientY) < fingerSlop) return
        resting = false
        inNextFrame(() => {
          if (live) handlers.onMove(ev)
        })
      }
      const onUp = (ev: PointerEvent) => {
        if (ev.pointerId !== pointerId) return
        runWaitingWork()
        detach()
        handlers.onEnd(ev)
      }
      const onCancel = (ev: PointerEvent) => {
        if (ev.pointerId !== pointerId) return
        detach()
        handlers.onCancel?.(false)
      }
      el.addEventListener('pointermove', onMove)
      el.addEventListener('pointerup', onUp)
      el.addEventListener('pointercancel', onCancel)
      // A pointer that is no longer active (the press already ended) cannot be captured;
      // the listeners above still see its up, so the drag ends cleanly either way.
      try {
        el.setPointerCapture(pointerId)
      } catch {
        /* capture is an optimisation, not a requirement */
      }
      release.current = (dropped) => {
        detach()
        handlers.onCancel?.(dropped)
      }
    },
    [surface, fingerSlop],
  )

  // What a press does where it lands waits for the release, so that the first of two
  // fingers coming down to zoom does nothing.
  const tap = useCallback((e: Press, action: () => void) => begin(e, { onMove: () => {}, onEnd: action }), [begin])

  useEffect(() => () => void release.current?.(false), [])

  return useMemo(() => ({ begin, tap, cancel, isDragging }), [begin, tap, cancel, isDragging])
}
