import { useCallback, useEffect, useState } from 'react'
import {
  generateClusterKey, getClusterSettings, putClusterSettings,
  type ClusterSettings,
} from '../../api'
import { useAutoClear } from '../../messages'
import { ClusterUnlock } from '../models/ClusterUnlock'
import { Button } from '../ui/Button'
import { Input } from '../ui/Field'
import { Section } from '../ui/Section'

export function ClusterSettingsPanel() {
  const [settings, setSettings] = useState<ClusterSettings | null>(null)
  const [username, setUsername] = useState('')
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  useAutoClear(error, setError)
  useAutoClear(notice, setNotice)

  const refresh = useCallback(() => {
    getClusterSettings()
      .then((next) => {
        setSettings(next)
        setUsername(next.cluster_user)
      })
      .catch((e: Error) => setError(e.message))
  }, [])

  useEffect(refresh, [refresh])

  const saveUsername = async () => {
    setBusy(true)
    setError(null)
    try {
      const next = await putClusterSettings(username.trim())
      setSettings(next)
      setUsername(next.cluster_user)
      setNotice('Cluster username saved.')
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const makeKey = async () => {
    if (settings?.has_key && !window.confirm('Generate a new SSH key? Your previous key will be replaced and must be updated on the cluster.')) {
      return
    }
    setBusy(true)
    setError(null)
    try {
      await generateClusterKey()
      refresh()
      setNotice('SSH key generated. Add the public key in your cluster SSH-key console.')
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const copyKey = () => {
    if (!settings?.public_key) return
    navigator.clipboard?.writeText(settings.public_key)
    setCopied(true)
    window.setTimeout(() => setCopied(false), 1500)
  }

  if (!settings) {
    return error ? <p className="text-sm text-danger">{error}</p> : null
  }

  return (
    <Section
      title="Cluster (SLURM)"
      className="mb-0"
      data-testid="cluster-settings"
      description={settings.enabled
        ? `Submit training runs under your own login on ${settings.host}. Generate an ed25519 key, register its public half in your cluster SSH-key console, and enter your cluster username below.`
        : 'No SLURM cluster is configured on this deployment.'}
    >
      {error && <p className="mb-3 text-sm text-danger" data-testid="cluster-settings-error">{error}</p>}
      {notice && <p className="mb-3 text-sm text-ok" data-testid="cluster-settings-notice">{notice}</p>}

      {settings.enabled && (
        <div className="space-y-4">
          <div className="rounded border border-line p-3">
            <label htmlFor="cluster-username" className="mb-1 block text-sm font-medium text-ink">
              Cluster username
            </label>
            <div className="flex flex-wrap items-center gap-2">
              <Input
                id="cluster-username"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') void saveUsername() }}
                placeholder="e.g. jdoe"
                data-testid="cluster-username"
                className="w-56"
              />
              <Button size="xs" variant="primary" disabled={busy}
                      data-testid="cluster-username-save" onClick={() => void saveUsername()}>
                Save
              </Button>
            </div>
            <p className="mt-1 text-xs text-ink-muted">
              Every cluster training run you start is uploaded, polled and billed under this login.
            </p>
          </div>

          <div className="rounded border border-line p-3">
            <div className="mb-2 flex flex-wrap items-center gap-2">
              <span className="text-sm font-medium text-ink">SSH public key (ed25519)</span>
              <div className="ml-auto flex items-center gap-1.5">
                {settings.has_key && (
                  <Button size="xs" onClick={copyKey} data-testid="cluster-copy-key">
                    {copied ? 'Copied' : 'Copy'}
                  </Button>
                )}
                <Button size="xs" variant={settings.has_key ? 'outline' : 'primary'} disabled={busy}
                        onClick={() => void makeKey()} data-testid="cluster-generate-key">
                  {settings.has_key ? 'Regenerate key' : 'Generate SSH key'}
                </Button>
              </div>
            </div>
            {settings.has_key ? (
              <pre
                data-testid="cluster-public-key"
                className="overflow-x-auto whitespace-pre-wrap break-all rounded border border-line bg-ground p-2 font-mono text-xs text-ink"
              >
                {settings.public_key}
              </pre>
            ) : (
              <p className="text-xs text-ink-muted">
                No key yet. Generate one here and paste the public half into your cluster&apos;s
                SSH-key console.
              </p>
            )}
          </div>

          <ClusterUnlock onStatus={() => undefined} />
        </div>
      )}
    </Section>
  )
}
