import { useEffect, useState } from 'react'

/** How much of the window's foot the phone's own keyboard covers: Safari lays it over the
 *  page rather than shrinking the page, so what is pinned to the foot has to climb over it. */
function useCoveredFoot(): number {
  const [covered, setCovered] = useState(0)
  useEffect(() => {
    const seen = window.visualViewport
    if (!seen) return
    const measure = () => setCovered(Math.max(0, Math.round(window.innerHeight - seen.height - seen.offsetTop)))
    measure()
    seen.addEventListener('resize', measure)
    seen.addEventListener('scroll', measure)
    return () => {
      seen.removeEventListener('resize', measure)
      seen.removeEventListener('scroll', measure)
    }
  }, [])
  return covered
}

/** The character keyboard on a phone: one row that scrolls along, above the phone's own
 *  keyboard, and only while a line is being edited. */
export function PhoneKeys({ keys, onInsert }: { keys: string[]; onInsert: (key: string) => void }) {
  const bottom = useCoveredFoot()
  return (
    <div data-testid="phone-keys" role="group" aria-label="Characters"
         // Keeps the focus in the line, or the edit closes and saves.
         onMouseDown={(e) => e.preventDefault()}
         style={{ bottom }}
         className="fixed inset-x-0 z-30 flex gap-1 overflow-x-auto border-t border-line bg-surface px-2 py-1 no-scrollbar">
      {keys.map((key, i) => (
        // On click and not on press, so a swipe along the row inserts nothing.
        <button key={i} type="button" title={`Insert ${key}`} onClick={() => onInsert(key)}
                className="flex shrink-0 items-center justify-center rounded border border-line px-1 font-ocr text-lg leading-none">
          {key}
        </button>
      ))}
    </div>
  )
}
