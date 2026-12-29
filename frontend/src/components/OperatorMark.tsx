import type { Operator } from '../api'

/** Who runs this deployment, small. */
export function OperatorMark({ operator }: { operator: Operator }) {
  const mark = operator.logo ? `url("${operator.logo}") center / contain no-repeat` : null
  const inside = (
    <>
      <span>by</span>
      {mark && <span aria-hidden data-testid="operator-logo" className="h-4 w-4 bg-current" style={{ mask: mark }} />}
      <span className="font-medium">{operator.name}</span>
    </>
  )
  const className = 'inline-flex items-center gap-1'
  return operator.url
    ? <a data-testid="operator" href={operator.url} target="_blank" rel="noreferrer"
         className={`${className} hover:text-accent-ink`}>{inside}</a>
    : <span data-testid="operator" className={className}>{inside}</span>
}
