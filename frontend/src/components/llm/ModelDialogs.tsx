import { useEffect, useState } from 'react'

import { createLlmModel, patchLlmModel, probeLlmConnection, type LlmConnection, type LlmModel } from '../../api'
import { Button } from '../ui/Button'
import { Input, Textarea } from '../ui/Field'
import { ImageSizeField } from './ImageSizeField'
import { DialogField, LlmFormDialog } from './LlmFormDialog'

export function AddModelDialog({ connection, onSaved, onClose }: {
  connection: LlmConnection
  onSaved: () => void
  onClose: () => void
}) {
  const [model, setModel] = useState('')
  const [label, setLabel] = useState('')
  const [edge, setEdge] = useState('1600')
  const [offered, setOffered] = useState<string[] | null>(null)
  const [refusal, setRefusal] = useState<string | null>(null)
  const offeredId = `llm-offered-${connection.id}`

  useEffect(() => {
    let current = true
    probeLlmConnection(connection.id)
      .then((answer) => { if (current) setOffered(answer.models) })
      .catch((reason: Error) => { if (current) setRefusal(reason.message) })
    return () => { current = false }
  }, [connection.id])

  const save = async () => {
    await createLlmModel(connection.id, {
      model: model.trim(), label: label.trim() || undefined, max_image_edge: Number(edge),
    })
    onSaved()
  }

  return (
    <LlmFormDialog title={`Add a model from ${connection.name}`} action="Add model"
                   disabled={!model.trim()} onSave={save} onClose={onClose}>
      <DialogField label="Model" help={(
        <span data-testid="llm-offered-count">
          {offered ? `${offered.length} model${offered.length === 1 ? '' : 's'} offered. Type to search them.`
            : refusal ? `The list of models could not be loaded: ${refusal}. Type the model's id.`
              : 'Asking the service which models it offers…'}
        </span>
      )}>
        <Input value={model} onChange={(e) => setModel(e.target.value)} list={offeredId} autoFocus size="md"
               data-testid="llm-model-id" className="w-full font-mono" />
      </DialogField>
      <datalist id={offeredId} data-testid="llm-offered">
        {offered?.map((id) => <option key={id} value={id} />)}
      </datalist>
      <DialogField label="Name" detail="optional">
        <Input value={label} onChange={(e) => setLabel(e.target.value)} placeholder={model} size="md"
               data-testid="llm-model-label" className="w-full" />
      </DialogField>
      <ImageSizeField value={edge} onChange={setEdge} />
    </LlmFormDialog>
  )
}

export function ModelSettingsDialog({ model, onSaved, onClose }: {
  model: LlmModel
  onSaved: () => void
  onClose: () => void
}) {
  const [edge, setEdge] = useState(String(model.max_image_edge))
  const [tokens, setTokens] = useState(model.max_tokens === null ? '' : String(model.max_tokens))
  const [atOnce, setAtOnce] = useState(model.max_concurrency === null ? '' : String(model.max_concurrency))
  const [extra, setExtra] = useState(model.extra_body === '{}' ? '' : model.extra_body)

  const save = async () => {
    await patchLlmModel(model.id, {
      max_image_edge: Number(edge),
      max_tokens: tokens.trim() ? Number(tokens) : null,
      max_concurrency: atOnce.trim() ? Number(atOnce) : null,
      extra_body: extra.trim() || '{}',
    })
    onSaved()
  }

  return (
    <LlmFormDialog title={model.label} action="Save" onSave={save} onClose={onClose}>
      <RetiredPrompt model={model} onCleared={onSaved} />
      <ImageSizeField value={edge} onChange={setEdge} />
      <div className="space-y-3 border-t border-line pt-3">
        <h3 className="text-xs font-semibold text-ink-muted">Advanced</h3>
        <div className="grid grid-cols-2 gap-3">
          <DialogField label="Longest answer" detail="in tokens">
            <Input value={tokens} onChange={(e) => setTokens(e.target.value)} type="number" min={1} size="md"
                   placeholder="Set by the service" data-testid="llm-model-tokens" className="w-full" />
          </DialogField>
          <DialogField label="Pages at once">
            <Input value={atOnce} onChange={(e) => setAtOnce(e.target.value)} type="number" min={1} size="md"
                   placeholder="No limit" data-testid="llm-model-concurrency" className="w-full" />
          </DialogField>
        </div>
        <DialogField label="Extra request fields" detail="as JSON"
                     help="Sent with every request, for example to turn off a model's thinking.">
          <Textarea value={extra} onChange={(e) => setExtra(e.target.value)} rows={2}
                    placeholder='{"chat_template_kwargs": {"enable_thinking": false}}'
                    data-testid="llm-model-extra" className="block w-full font-mono" />
        </DialogField>
      </div>
    </LlmFormDialog>
  )
}

/** Wording an older version kept per model. It is no longer sent, only kept to copy. */
function RetiredPrompt({ model, onCleared }: { model: LlmModel; onCleared: () => void }) {
  const [copied, setCopied] = useState(false)
  const [error, setError] = useState<string | null>(null)
  if (!model.prompt.trim()) return null

  const clear = async () => {
    try {
      await patchLlmModel(model.id, { prompt: '' })
      onCleared()
    } catch (reason) {
      setError((reason as Error).message)
    }
  }

  return (
    <div data-testid="llm-legacy-prompt" className="rounded border border-warn/40 bg-warn/10 p-2 text-xs text-ink">
      <div className="mb-1 flex flex-wrap items-center gap-2">
        <span className="font-medium text-warn">Old prompt of this model, no longer sent</span>
        <Button size="xs" onClick={() => {
          navigator.clipboard?.writeText(model.prompt)
          setCopied(true)
          window.setTimeout(() => setCopied(false), 1500)
        }}>
          {copied ? 'Copied' : 'Copy'}
        </Button>
        <Button size="xs" variant="ghost" onClick={clear} data-testid="llm-legacy-prompt-clear">Clear</Button>
      </div>
      <pre className="max-h-32 overflow-auto whitespace-pre-wrap font-mono text-[11px] text-ink-muted">{model.prompt}</pre>
      {error && <p className="mt-1 text-danger">{error}</p>}
    </div>
  )
}
