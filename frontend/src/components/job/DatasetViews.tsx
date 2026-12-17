import { Link } from 'react-router-dom'

export type DatasetView = 'pages' | 'transcript' | 'entities' | 'history'

const VIEWS: { view: DatasetView; label: string; path: string; title: string }[] = [
  { view: 'pages', label: 'Pages', path: '', title: 'The pages, their state and the scans' },
  { view: 'transcript', label: 'Transcript', path: '/transcript',
    title: 'Read the recognized text in order - reviewed lines in full ink' },
  { view: 'entities', label: 'Entities', path: '/entities',
    title: 'Tag people, places, organizations, dates and terms in the text' },
  { view: 'history', label: 'History', path: '/history', title: 'Every run of the dataset, and the way back from one' },
]

/** The ways into a text dataset, as tabs under its header. They are pages of their own, so
 *  they are links, and each shows the same strip. */
export function DatasetViews({ jobId, active, className = '' }: {
  jobId: string
  active: DatasetView
  className?: string
}) {
  return (
    <nav aria-label="Dataset views" data-testid="dataset-views" className={`flex gap-5 text-sm ${className}`.trim()}>
      {VIEWS.map(({ view, label, path, title }) => (
        <Link key={view} to={`/jobs/${jobId}${path}`} title={title} data-view={view}
              aria-current={view === active ? 'page' : undefined}
              className={`py-1.5 ${view === active
                ? 'font-semibold text-ink shadow-[inset_0_-2px_0_var(--color-accent)]'
                : 'text-ink-muted hover:text-ink'}`}>
          {label}
        </Link>
      ))}
    </nav>
  )
}
