import { useState } from 'react'

import { createLlmConnection, patchLlmConnection, type LlmConnection } from '../../api'
import { Input } from '../ui/Field'
import { sendsKeyInTheOpen } from './connectionSafety'
import { DialogField, LlmFormDialog } from './LlmFormDialog'

/** Adds a connection, or edits the one given. */
export function ConnectionDialog({ connection, secretConfigured, secretTooShort, onSaved, onClose }: {
  connection?: LlmConnection
  secretConfigured: boolean
  secretTooShort: boolean
  onSaved: (saved: LlmConnection) => void
  onClose: () => void
}) {
  const [name, setName] = useState(connection?.name ?? '')
  const [baseUrl, setBaseUrl] = useState(connection?.base_url ?? '')
  const [apiKey, setApiKey] = useState('')
  const hasKey = !!apiKey.trim() || !!connection?.has_key

  const save = async () => {
    const fields = { name: name.trim(), base_url: baseUrl.trim(), ...(apiKey.trim() ? { api_key: apiKey.trim() } : {}) }
    onSaved(connection ? await patchLlmConnection(connection.id, fields) : await createLlmConnection(fields))
  }

  return (
    <LlmFormDialog title={connection ? 'Edit connection' : 'Add connection'}
                   action={connection ? 'Save and test' : 'Add and test'}
                   disabled={!name.trim() || !baseUrl.trim()} onSave={save} onClose={onClose}>
      <DialogField label="Name">
        <Input value={name} onChange={(e) => setName(e.target.value)} autoFocus size="md"
               data-testid="llm-name" className="w-full" />
      </DialogField>
      <DialogField label="Address" help="Any service that works like the OpenAI API. The address usually ends in /v1.">
        <Input value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} size="md" inputMode="url"
               placeholder="https://api.example.com/v1" data-testid="llm-base-url" className="w-full font-mono" />
      </DialogField>
      <DialogField label="API key" detail="optional" help={secretConfigured
        ? 'Stored encrypted and never shown again.'
        : <span data-testid="llm-no-secret">
            {secretTooShort
              ? 'The LLM_SECRET_KEY of this server is too short to store keys safely. '
              : 'This server has no LLM_SECRET_KEY, so it cannot store a key. '}
            Services without a key work.
          </span>}>
        <Input value={apiKey} onChange={(e) => setApiKey(e.target.value)} type="password" size="md"
               autoComplete="off" disabled={!secretConfigured}
               placeholder={connection?.has_key ? 'Leave empty to keep the saved key' : ''}
               data-testid="llm-api-key" className="w-full" />
      </DialogField>
      {sendsKeyInTheOpen(baseUrl, hasKey) && (
        <p className="rounded border border-warn/40 bg-warn/10 p-2 text-xs text-warn" data-testid="llm-key-in-the-open">
          This address starts with http://, so the key is sent unencrypted. Use https:// unless the
          service runs in your own network.
        </p>
      )}
    </LlmFormDialog>
  )
}
