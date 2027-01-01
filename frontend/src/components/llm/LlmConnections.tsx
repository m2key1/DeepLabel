import { useCallback, useEffect, useState } from 'react'

import { getLlmSettings, probeLlmConnection, type LlmConnection, type LlmSettings } from '../../api'
import { useAuth } from '../../auth'
import { useAutoClear } from '../../messages'
import { PlusIcon } from '../icons'
import { Button } from '../ui/Button'
import { EmptyState } from '../ui/EmptyState'
import { Section } from '../ui/Section'
import { ConnectionCard, type TestResult } from './ConnectionCard'
import { ConnectionDialog } from './ConnectionDialog'
import { DefaultPrompt } from './DefaultPrompt'

export function LlmConnections() {
  const { isAdmin } = useAuth()
  const [settings, setSettings] = useState<LlmSettings | null>(null)
  const [tests, setTests] = useState<Record<number, TestResult>>({})
  const [dialog, setDialog] = useState<'add' | LlmConnection | null>(null)
  const [error, setError] = useState<string | null>(null)
  useAutoClear(error, setError)

  const refresh = useCallback(() => {
    getLlmSettings().then(setSettings).catch((e: Error) => setError(e.message))
  }, [])
  useEffect(refresh, [refresh])

  const change = (work: () => Promise<unknown>) => {
    setError(null)
    work().then(refresh).catch((e: Error) => setError(e.message))
  }

  const test = async (id: number) => {
    const report = (result: TestResult) => setTests((all) => ({ ...all, [id]: result }))
    report('testing')
    try {
      report({ offered: (await probeLlmConnection(id)).models.length })
    } catch (e) {
      report({ refusal: (e as Error).message })
    }
  }

  if (!settings) return error && <p className="text-sm text-danger" data-testid="llm-error">{error}</p>

  const addButton = settings.enabled && (
    <Button variant="primary" onClick={() => setDialog('add')} data-testid="llm-add-connection">
      <PlusIcon />
      Add connection
    </Button>
  )
  const none = settings.connections.length === 0

  return (
    <>
      <Section
        title="LLM connections"
        data-testid="llm-connections"
        actions={!none && addButton && <div className="ml-auto">{addButton}</div>}
        description="Services whose language models can read your pages. Reading is billed to the
          connection's key, so to its owner once it is published."
      >
        {!settings.enabled && (
          <p className="mb-3 rounded border border-warn/40 bg-warn/10 p-3 text-xs text-warn" data-testid="llm-disabled">
            Switched off on this deployment (ENABLE_LLM_OCR). Existing connections stay listed.
          </p>
        )}
        {isAdmin && settings.secret_too_short && (
          <p className="mb-3 rounded border border-warn/40 bg-warn/10 p-3 text-xs text-warn" data-testid="llm-short-secret">
            The LLM_SECRET_KEY of this server is shorter than 32 characters, so no new keys can be saved. Keys
            saved before still work. The deployment guide says how to change it without entering them again.
          </p>
        )}
        {error && <p role="alert" className="mb-2 text-sm text-danger" data-testid="llm-error">{error}</p>}
        {none ? (
          <EmptyState action={addButton}>
            No connections yet. Connect a hosted provider or your own server to let language models
            read pages as well.
          </EmptyState>
        ) : settings.connections.map((connection) => (
          <ConnectionCard key={connection.id} connection={connection} enabled={settings.enabled}
                          test={tests[connection.id]} onTest={() => test(connection.id)}
                          onEdit={() => setDialog(connection)} change={change} refresh={refresh} />
        ))}
      </Section>

      <Section title="What the models are told" className="mb-0"
               description="Used on your runs unless a dataset has its own prompt or images.">
        <DefaultPrompt canEdit={settings.enabled} onError={setError} />
      </Section>

      {dialog && (
        <ConnectionDialog connection={dialog === 'add' ? undefined : dialog}
                          secretConfigured={settings.secret_configured}
                          secretTooShort={settings.secret_too_short}
                          onSaved={(saved) => {
                            refresh()
                            test(saved.id)
                          }}
                          onClose={() => setDialog(null)} />
      )}
    </>
  )
}
