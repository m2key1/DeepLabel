import { useState } from 'react'

import {
  deleteLlmConnection, deleteLlmModel, patchLlmConnection, patchLlmModel,
  type LlmConnection, type LlmModel,
} from '../../api'
import { useAuth } from '../../auth'
import { ConfirmDialog, type Question } from '../ConfirmDialog'
import { CheckIcon, KebabIcon, PlusIcon } from '../icons'
import { ActionMenu, type MenuAction } from '../job/ActionMenu'
import { Badge } from '../ui/Badge'
import { Button } from '../ui/Button'
import { cardChrome } from '../ui/Card'
import { SwitchKnob } from '../ui/SwitchKnob'
import { sendsKeyInTheOpen } from './connectionSafety'
import { imageSizeName } from './imageSizes'
import { AddModelDialog, ModelSettingsDialog } from './ModelDialogs'
import { PagesThisMonth, UsageDialog } from './UsageDialog'
import { VisibilityBadge } from './VisibilityBadge'

export type TestResult = 'testing' | { offered: number } | { refusal: string }

/** Runs a change, then loads the page again or says why it was refused. */
type Change = (work: () => Promise<unknown>) => void

function ModelRow({ model, editable, change, refresh, ask }: {
  model: LlmModel
  editable: boolean
  change: Change
  refresh: () => void
  ask: (question: Question) => void
}) {
  const [openSettings, setOpenSettings] = useState(false)
  const quiet = model.enabled ? 'text-ink-muted' : 'text-ink-subtle'

  return (
    <div data-testid="llm-model" data-label={model.label} data-enabled={model.enabled}
         className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-line px-4 py-2.5">
      <div className="min-w-0 flex-1 basis-full sm:basis-40">
        <div className={`text-sm font-medium ${model.enabled ? 'text-ink' : 'text-ink-subtle'}`}>{model.label}</div>
        <code className="block break-all text-xs text-ink-subtle">{model.model}</code>
      </div>
      <div className={`flex-1 text-xs sm:w-36 sm:flex-none ${quiet}`} data-testid="llm-model-size-shown">
        {imageSizeName(model.max_image_edge) ?? 'Custom'}{' '}
        <span className="font-mono">{model.max_image_edge} px</span>
      </div>
      {editable ? (
        <div className="flex items-center gap-1.5">
          <button type="button" role="switch" aria-checked={model.enabled} aria-label={`Use ${model.label}`}
                  title={model.enabled ? 'On: datasets can be read with it' : 'Off: not offered for reading'}
                  data-testid="llm-model-toggle"
                  onClick={() => change(() => patchLlmModel(model.id, { enabled: !model.enabled }))}
                  className="inline-flex items-center justify-center rounded p-1.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent">
            <SwitchKnob on={model.enabled} onColor="bg-accent" />
          </button>
          <Button size="xs" onClick={() => setOpenSettings(true)} data-testid="llm-model-edit">Settings</Button>
          <ActionMenu trigger={<KebabIcon />} testId="llm-model-menu" label={`Actions for ${model.label}`}
                      title="More actions" actions={[{
                        label: 'Remove model', testId: 'llm-model-delete', danger: true,
                        onSelect: () => ask({
                          title: `Remove ${model.label}?`,
                          text: 'Datasets set to be read with it stop using it.',
                          action: 'Remove', danger: true,
                          onConfirm: () => change(() => deleteLlmModel(model.id)),
                        }),
                      }]} />
        </div>
      ) : !model.enabled && <span className="text-xs text-ink-subtle">Off</span>}
      {openSettings && (
        <ModelSettingsDialog model={model} onSaved={refresh} onClose={() => setOpenSettings(false)} />
      )}
    </div>
  )
}

function TestOutcome({ result }: { result: TestResult }) {
  if (result === 'testing') return <span role="status" className="text-ink-subtle">Testing…</span>
  if ('refusal' in result) {
    return <span role="status" className="text-danger" data-testid="llm-test-failed">{result.refusal}</span>
  }
  return (
    <span role="status" className="inline-flex items-center gap-1 text-ok" data-testid="llm-test-ok">
      <CheckIcon />
      Connected, {result.offered} model{result.offered === 1 ? '' : 's'} offered
    </span>
  )
}

export function ConnectionCard({ connection, enabled, test, onTest, onEdit, change, refresh }: {
  connection: LlmConnection
  /** Whether this deployment uses language models at all; without, the card is only read. */
  enabled: boolean
  test?: TestResult
  onTest: () => void
  onEdit: () => void
  change: Change
  refresh: () => void
}) {
  const { isAdmin } = useAuth()
  const [adding, setAdding] = useState(false)
  const [openUsage, setOpenUsage] = useState(false)
  const [question, setQuestion] = useState<Question | null>(null)
  const editable = connection.editable && enabled

  const actions: MenuAction[] = []
  if (editable) {
    actions.push({ label: 'Edit name, address or key', testId: 'llm-edit', onSelect: onEdit })
  }
  if (editable && isAdmin) {
    actions.push({
      label: connection.shared ? 'Make private' : 'Publish to everyone',
      hint: connection.shared
        ? 'Only you can then see it and read with it.'
        : 'Admins only. Everyone can read with it, billed to your key. You see who reads how much and can set a limit.',
      testId: 'llm-publish',
      onSelect: () => change(() => patchLlmConnection(connection.id, { shared: !connection.shared })),
    })
  }
  if (enabled && isAdmin) {
    actions.push({
      label: connection.self_hosted ? 'Not self-hosted' : 'Mark as self-hosted',
      hint: connection.self_hosted
        ? 'Datasets that keep their pages in the house can then not be read with it.'
        : 'Admins only. It runs in the house, so datasets kept from external services may use it.',
      testId: 'llm-mark-self-hosted',
      onSelect: () => change(() => patchLlmConnection(connection.id, { self_hosted: !connection.self_hosted })),
    })
  }
  if (editable && connection.has_key) {
    actions.push({
      label: 'Delete the key', testId: 'llm-clear-key', danger: true,
      onSelect: () => setQuestion({
        title: `Delete the key of ${connection.name}?`,
        text: 'Reading with its models fails until a new key is entered, unless the service needs none.',
        action: 'Delete key', danger: true,
        onConfirm: () => change(() => patchLlmConnection(connection.id, { api_key: null })),
      }),
    })
  }
  if (editable) {
    actions.push({
      label: 'Delete connection', testId: 'llm-delete', danger: true,
      onSelect: () => setQuestion({
        title: `Delete ${connection.name}?`,
        text: 'Its key and its models are deleted with it.',
        action: 'Delete', danger: true,
        onConfirm: () => change(() => deleteLlmConnection(connection.id)),
      }),
    })
  }

  return (
    <div data-testid="llm-connection" data-name={connection.name} data-shared={connection.shared}
         className={`mb-3 ${cardChrome}`}>
      <div className="flex items-start gap-2 px-4 py-3">
        <div className="min-w-0 flex-1" data-testid="llm-connection-head">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-semibold">{connection.name}</h3>
            <VisibilityBadge shared={connection.shared} />
            {connection.self_hosted && <Badge data-testid="llm-self-hosted">Self-hosted</Badge>}
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-ink-muted">
            <code className="break-all">{connection.base_url}</code>
            <span data-testid="llm-key-state">
              {!connection.has_key ? 'No key' : connection.key_hint ? `Key ends in ${connection.key_hint}` : 'Key saved'}
            </span>
            {sendsKeyInTheOpen(connection.base_url, connection.has_key) && (
              <span className="text-warn" data-testid="llm-key-in-the-open">Key is sent unencrypted</span>
            )}
            {connection.shared && <span data-testid="llm-owner">published by {connection.owner}</span>}
            {connection.shared && connection.editable && (
              <PagesThisMonth connection={connection} onOpen={() => setOpenUsage(true)} />
            )}
            {test && <TestOutcome result={test} />}
          </div>
        </div>
        <div className="flex items-center gap-1.5">
          {enabled && (
            <Button size="xs" onClick={onTest} disabled={test === 'testing'} data-testid="llm-test"
                    title="Check that the address and the key work">
              Test
            </Button>
          )}
          <ActionMenu trigger={<KebabIcon />} testId="llm-connection-menu" label={`Actions for ${connection.name}`}
                      title="More actions" actions={actions} />
        </div>
      </div>
      {connection.models.map((model) => (
        <ModelRow key={model.id} model={model} editable={editable} change={change} refresh={refresh}
                  ask={setQuestion} />
      ))}
      {(editable || connection.models.length === 0) && (
        <div className="flex items-center gap-2 border-t border-line px-2 py-1.5">
          {editable && (
            <Button size="xs" variant="ghost" onClick={() => setAdding(true)} data-testid="llm-add-model">
              <PlusIcon />
              Add model
            </Button>
          )}
          {connection.models.length === 0 && <span className="px-2 text-xs text-ink-subtle">No models yet.</span>}
        </div>
      )}
      {adding && <AddModelDialog connection={connection} onSaved={refresh} onClose={() => setAdding(false)} />}
      {openUsage && (
        <UsageDialog connection={connection} canEdit={enabled} onSaved={refresh} onClose={() => setOpenUsage(false)} />
      )}
      {question && <ConfirmDialog question={question} onClose={() => setQuestion(null)} />}
    </div>
  )
}
