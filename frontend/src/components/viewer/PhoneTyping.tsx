import { useEffect, useState } from 'react'
import { lineCropUrl } from '../../api'
import type { Line } from '../../api'
import { getRecentKeys, noteRecentKey, recentFirst } from '../../util'

/** Where the visible part of the page ends while `typing`, and how much of the page lies below
 *  it: Safari lays the phone's keyboard over the page rather than shrinking the page, and moves
 *  the page up behind it for a line low on the screen. Not worked out from innerHeight, which
 *  Safari shrinks along once the page has moved. */
export function useVisibleFoot(typing: boolean): { foot: number | null; covered: number } {
  const [foot, setFoot] = useState<number | null>(null)
  useEffect(() => {
    const seen = window.visualViewport
    if (!seen || !typing) return
    const measure = () => setFoot(Math.round(seen.offsetTop + seen.height))
    measure()
    seen.addEventListener('resize', measure)
    seen.addEventListener('scroll', measure)
    return () => {
      seen.removeEventListener('resize', measure)
      seen.removeEventListener('scroll', measure)
      setFoot(null)
    }
  }, [typing])
  return { foot, covered: foot === null ? 0 : Math.max(0, document.documentElement.clientHeight - foot) }
}

// Along the strip only, or a swipe that is not quite level drags the page about instead.
const SWIPED = 'touch-pan-x overflow-x-auto overscroll-x-contain no-scrollbar'

/** What a phone shows above its own keyboard while a line is edited: the line's picture, as the
 *  scan is not beside the text there, and the character keyboard in one row. Pinned rather than
 *  in the list, whose lines would move under the finger as it came and went.
 *
 *  The characters last used lead the row. Mount it anew for each line: only then is the row
 *  put in order, so no character moves while it is being aimed at. */
export function PhoneTyping({ line, keys, foot, onInsert }: {
  line: Line
  keys: string[]
  /** Where the visible part of the page ends, which the strip stands on. */
  foot: number | null
  onInsert: (key: string) => void
}) {
  const [recent] = useState(getRecentKeys)
  return (
    // Keeps the focus in the line, or the edit closes and saves.
    <div onMouseDown={(e) => e.preventDefault()} style={foot === null ? { bottom: 0 } : { top: foot }}
         className={`fixed inset-x-0 z-30 border-t border-line bg-surface ${foot === null ? '' : '-translate-y-full'}`}>
      {/* At a height it can be read at: a long line runs off the side and is swiped along. */}
      <div data-testid="phone-line-picture"
           className={`flex h-16 items-center bg-raised px-2 ${SWIPED}`}>
        <img src={lineCropUrl(line)} alt="The line on the scan" className="h-14 max-w-none shrink-0" />
      </div>
      {keys.length > 0 && (
        <div data-testid="phone-keys" role="group" aria-label="Characters"
             className={`flex gap-1 border-t border-line px-2 py-1 ${SWIPED}`}>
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
