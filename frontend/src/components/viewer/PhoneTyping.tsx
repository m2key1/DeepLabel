import { useEffect, useState } from 'react'
import { lineCropUrl } from '../../api'
import type { Line } from '../../api'
import { getRecentKeys, noteRecentKey, recentFirst } from '../../util'

/** How much of the window's foot the phone's own keyboard covers while `typing`: Safari lays it
 *  over the page rather than shrinking the page, so what is pinned to the foot has to climb over it. */
export function useCoveredFoot(typing: boolean): number {
  const [covered, setCovered] = useState(0)
  useEffect(() => {
    const seen = window.visualViewport
    if (!seen || !typing) return
    const measure = () => setCovered(Math.max(0, Math.round(window.innerHeight - seen.height - seen.offsetTop)))
    measure()
    seen.addEventListener('resize', measure)
    seen.addEventListener('scroll', measure)
    return () => {
      seen.removeEventListener('resize', measure)
      seen.removeEventListener('scroll', measure)
      setCovered(0)
    }
  }, [typing])
  return covered
}

/** What a phone shows above its own keyboard while a line is edited: the line's picture, as the
 *  scan is not beside the text there, and the character keyboard in one row. Pinned rather than
 *  in the list, whose lines would move under the finger as it came and went.
 *
 *  The characters last used lead the row. Mount it anew for each line: only then is the row
 *  put in order, so no character moves while it is being aimed at. */
export function PhoneTyping({ line, keys, bottom, onInsert }: {
  line: Line
  keys: string[]
  bottom: number
  onInsert: (key: string) => void
}) {
  const [recent] = useState(getRecentKeys)
  return (
    // Keeps the focus in the line, or the edit closes and saves.
    <div onMouseDown={(e) => e.preventDefault()} style={{ bottom }}
         className="fixed inset-x-0 z-30 border-t border-line bg-surface">
      {/* At a height it can be read at: a long line runs off the side and is swiped along. */}
      <div data-testid="phone-line-picture"
           className="flex h-16 items-center overflow-x-auto bg-raised px-2 no-scrollbar">
        <img src={lineCropUrl(line)} alt="The line on the scan" className="h-14 max-w-none shrink-0" />
      </div>
      {keys.length > 0 && (
        <div data-testid="phone-keys" role="group" aria-label="Characters"
             className="flex gap-1 overflow-x-auto border-t border-line px-2 py-1 no-scrollbar">
          {recentFirst(keys, recent).map((key, i) => (
            // On click and not on press, so a swipe along the row inserts nothing.
            <button key={i} type="button" title={`Insert ${key}`} onClick={() => { noteRecentKey(key); onInsert(key) }}
                    className="flex shrink-0 items-center justify-center rounded border border-line px-1 font-ocr text-lg leading-none">
              {key}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
