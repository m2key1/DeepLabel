import { useCallback, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import {
  answerClusterSession, closeClusterSession, getClusterSession, openClusterSession,
} from '../../api'
import type { ClusterSession, ClusterUnlock as Unlock } from '../../api'
import { modalBtn, modalPrimaryBtn } from '../Modal'
import { useAutoClear } from '../../messages'
import { controlClass } from '../ui/Field'

interface ClusterUnlockProps {
  // Begin the login as soon as this renders. The training form does; a reconnect
  // offered next to a running run waits for the click, so a page load never dials out.
  autoStart?: boolean
  canUnlock?: boolean
  onStatus?: (status: ClusterSession) => void
}

const inputClass = controlClass('md', 'w-full')

export function ClusterUnlock({ autoStart = false, canUnlock = true, onStatus }: ClusterUnlockProps) {
  const [session, setSession] = useState<ClusterSession | null>(null)
  const [unlock, setUnlock] = useState<Unlock | null>(null)
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useAutoClear(error, setError)

  const onStatusRef = useRef(onStatus)
  useEffect(() => {
    onStatusRef.current = onStatus
  }, [onStatus])
  const report = useCallback((status: ClusterSession) => {
    setSession(status)
    onStatusRef.current?.(status)
  }, [])

  const connect = useCallback(async () => {
    setBusy(true)
    setError(null)
    try {
      const started = await openClusterSession()
      setUnlock(started.connected ? null : started)
      report({ ...(session ?? { enabled: true }), enabled: true, connected: started.connected })
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }, [report, session])

  useEffect(() => {
    getClusterSession()
      .then((s) => {
        report(s)
        if (autoStart && canUnlock && s.enabled && s.configured !== false && !s.connected) {
          void openClusterSession()
            .then((started) => {
              setUnlock(started.connected ? null : started)
              report({ ...s, connected: started.connected })
            })
            .catch((e: Error) => setError(e.message))
        }
      })
      .catch((e: Error) => setError(e.message))
  }, [autoStart, canUnlock, report])

  const verify = async () => {
    if (!unlock?.session_id) return
    setBusy(true)
    setError(null)
    try {
      await answerClusterSession(unlock.session_id, code)
      report({ ...(session ?? { enabled: true }), enabled: true, connected: true })
      setUnlock(null)
      setCode('')
    } catch (e) {
      setError((e as Error).message)
      setUnlock(null)
    } finally {
      setBusy(false)
    }
  }

  const disconnect = async () => {
    setBusy(true)
    setError(null)
    try {
      await closeClusterSession()
      report({ ...(session ?? { enabled: true }), enabled: true, connected: false })
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  if (!session?.enabled) return null

  return (
    <div data-testid="cluster-session"
         className="rounded border border-line p-3 text-sm">
      {session.connected ? (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-ok">
            Cluster session active{session.cluster_user ? ` (${session.cluster_user})` : ''}
          </span>
          <button onClick={() => void disconnect()} disabled={busy}
                  data-testid="cluster-disconnect"
                  className="ml-auto text-xs text-ink-muted hover:text-danger">
            Disconnect
          </button>
        </div>
      ) : session.configured === false ? (
        <span className="text-warn" data-testid="cluster-not-configured">
          Set your cluster username and generate an SSH key in{' '}
          <Link to="/settings?section=cluster" className="underline hover:no-underline">
            Settings → Cluster
          </Link>{' '}
          before connecting.
        </span>
      ) : !canUnlock ? (
        <span className="text-warn">
          No cluster session open.
        </span>
      ) : unlock ? (
        <>
          <label htmlFor="cluster-code" className="mb-1 block text-ink">
            {unlock.prompt}
          </label>
          <div className="flex gap-2">
            <input
              id="cluster-code"
              autoFocus
              autoComplete="one-time-code"
              inputMode="numeric"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && void verify()}
              className={inputClass}
            />
            <button onClick={() => void verify()} disabled={busy || !code.trim()}
                    className={`${modalPrimaryBtn} disabled:opacity-40`}>
              {busy ? 'Verifying…' : 'Verify'}
            </button>
          </div>
        </>
      ) : (
        <button onClick={() => void connect()} disabled={busy} data-testid="cluster-connect" className={modalBtn}>
          {busy ? 'Connecting…' : 'Connect to cluster'}
        </button>
      )}
      {error && <p className="mt-2 text-danger">{error}</p>}
    </div>
  )
}
