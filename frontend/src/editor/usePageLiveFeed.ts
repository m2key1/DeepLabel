import { useEffect, useRef } from 'react'
import { CLIENT_ID, pageEventsUrl } from '../api'
import type { PageChangeEvent, PageReview } from '../api'

function sameReview(a: PageReview, b: PageReview): boolean {
  return a.state === b.state && a.by === b.by && a.at === b.at && a.note === b.note
}

/** Streams the revisions that touch a page from `since` on, and calls `onChange` for every
 *  batch holding one this tab did not write - a colleague's, or the same person's in
 *  another tab or on another device - and when the page stands elsewhere in review than
 *  `review`, as shown here. This tab's own edits are already applied from their responses. */
export function usePageLiveFeed(
  pageId: number | undefined, since: number, review: PageReview | undefined, onChange: () => void,
) {
  const shown = useRef({ since, review, onChange })
  shown.current = { since, review, onChange }
  useEffect(() => {
    if (pageId === undefined) return
    const source = new EventSource(pageEventsUrl(pageId, shown.current.since))
    source.onmessage = (event) => {
      const { changes, review: stands } = JSON.parse(event.data) as PageChangeEvent
      const { review: known, onChange: changed } = shown.current
      if (changes.some((change) => change.client !== CLIENT_ID) || (known && !sameReview(known, stands))) changed()
    }
    return () => source.close()
  }, [pageId])
}
