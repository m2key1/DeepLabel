import { useEffect, useRef, useState } from 'react'
import { eventCombo } from '../settings'

/** Longer than this and the key was held: letting go ends what it showed. */
const HOLD_MS = 300

/** A view switch on one key: a tap turns it on until the next tap, holding the key shows it
 *  only until the key is let go. It is off wherever `live` is false. */
export function useFocusKey(combo: string | undefined, live: boolean) {
  const [on, setOn] = useState(false)
  const shown = useRef(on)
  shown.current = on
  useEffect(() => {
    if (!live) {
      setOn(false)
      return
    }
    let press: { code: string; at: number; wasOn: boolean } | null = null
    const onDown = (e: KeyboardEvent) => {
      const t = e.target
      if (t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement) return
      if (!combo || eventCombo(e) !== combo) return
      e.preventDefault()
      if (e.repeat) return
      press = { code: e.code, at: e.timeStamp, wasOn: shown.current }
      setOn(true)
    }
    const onUp = (e: KeyboardEvent) => {
      if (!press || e.code !== press.code) return
      setOn(e.timeStamp - press.at < HOLD_MS && !press.wasOn)
      press = null
    }
    const onBlur = () => {
      if (press) setOn(false)
      press = null
    }
    window.addEventListener('keydown', onDown)
    window.addEventListener('keyup', onUp)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('keydown', onDown)
      window.removeEventListener('keyup', onUp)
      window.removeEventListener('blur', onBlur)
    }
  }, [combo, live])
  return [on, setOn] as const
}
