import { useEffect, useState } from 'react'

import { getLlmConnectionUsage, patchLlmConnection, type LlmConnection, type LlmConnectionUsage } from '../../api'
import { Input } from '../ui/Field'
import { Table } from '../ui/Table'
import { DialogField, LlmFormDialog } from './LlmFormDialog'

const pages = (count: number) => `${count.toLocaleString()} page${count === 1 ? '' : 's'}`

const monthName = (month: string) =>
  new Date(`${month}-01T00:00:00Z`).toLocaleDateString('en', { month: 'long', timeZone: 'UTC' })

/** How much of a published connection is used up this month, which opens who used it. */
export function PagesThisMonth({ connection, onOpen }: { connection: LlmConnection; onOpen: () => void }) {
  const read = connection.pages_this_month ?? 0
  const limit = connection.monthly_page_limit ?? null
  const reached = limit !== null && read >= limit
  return (
    <button type="button" onClick={onOpen} data-testid="llm-usage" title="Who read them, and the monthly limit"
            className={`rounded underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
              reached ? 'text-warn' : 'text-accent-ink'}`}>
      {limit === null ? `${pages(read)} this month` : `${read.toLocaleString()} of ${pages(limit)} this month`}
      {reached && ' - limit reached'}
    </button>
  )
}

export function UsageDialog({ connection, canEdit, onSaved, onClose }: {
  connection: LlmConnection
  canEdit: boolean
  onSaved: () => void
  onClose: () => void
}) {
  const [usage, setUsage] = useState<LlmConnectionUsage | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [limit, setLimit] = useState(connection.monthly_page_limit?.toString() ?? '')
  useEffect(() => {
    getLlmConnectionUsage(connection.id).then(setUsage).catch((e: Error) => setError(e.message))
  }, [connection.id])

  const save = async () => {
    await patchLlmConnection(connection.id, { monthly_page_limit: limit === '' ? null : Number(limit) })
    onSaved()
  }

  return (
    <LlmFormDialog title={`Usage of ${connection.name}`} action="Save limit" disabled={!canEdit}
                   onSave={save} onClose={onClose}>
      <p className="text-xs text-ink-muted">
        Pages sent with this connection, all billed to your key. A page counts once for each model that reads it.
      </p>
      {error && <p role="alert" className="text-sm text-danger">{error}</p>}
      {usage && usage.people.length === 0 && (
        <p className="text-sm text-ink-muted" data-testid="llm-usage-none">
          Nobody has read a page with it this month or last.
        </p>
      )}
      {usage && usage.people.length > 0 && (
        <div className="max-h-64 overflow-y-auto">
          <Table caption="Pages read per person" rows={usage.people} rowKey={(row) => row.username}
                 rowProps={() => ({ 'data-testid': 'llm-usage-person' })}
                 columns={[
                   { key: 'person', label: 'Person', cell: (row) => <span className="break-all">{row.username}</span> },
                   { key: 'this', label: monthName(usage.month), align: 'right',
                     cell: (row) => <span className="font-mono tabular-nums">{row.this_month.toLocaleString()}</span> },
                   { key: 'last', label: monthName(usage.last_month), align: 'right',
                     cell: (row) => <span className="font-mono tabular-nums">{row.last_month.toLocaleString()}</span> },
                 ]} />
        </div>
      )}
      <DialogField label="Monthly page limit" detail="for everyone together, you included"
                   help="Empty means no limit. Once it is reached, no more pages are sent until the 1st of the next month (UTC).">
        <Input type="number" min={1} max={1000000} step={1} inputMode="numeric" placeholder="No limit" value={limit}
               disabled={!canEdit} data-testid="llm-usage-limit" className="w-full"
               onChange={(e) => setLimit(e.target.value)} />
      </DialogField>
    </LlmFormDialog>
  )
}
