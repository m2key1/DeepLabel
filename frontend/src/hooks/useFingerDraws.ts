import { useState } from 'react'

const KEY = 'deeplabel.fingerDraws'

/** The editors' Finger switch: one finger does what the pen does and two move the page.
 *  Kept on the device, as it is about the tablet in hand and not about the person. */
export function useFingerDraws() {
  const [on, setOn] = useState(() => localStorage.getItem(KEY) === '1')
  const toggle = () => {
    localStorage.setItem(KEY, on ? '0' : '1')
    setOn(!on)
  }
  return [on, toggle] as const
}

/** How the footer speaks of what draws, what moves the view, and that it does so anywhere. */
export const fingerWords = (on: boolean) => on
  ? ['a finger', 'two fingers', 'two fingers do so'] as const
  : ['the pen', 'fingers', 'a finger does so'] as const
