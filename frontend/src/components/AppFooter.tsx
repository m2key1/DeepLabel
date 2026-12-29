import { useEffect, useState } from 'react'
import { getMeta, type AppMeta } from '../api'
import { useSignInOptions } from '../hooks/useSignInOptions'
import { OperatorMark } from './OperatorMark'

const DEEPLABEL = 'https://github.com/m2key1/DeepLabel'

const linkClass = 'hover:text-accent-ink hover:underline'

/** The release this deployment runs - opening its notes - and where its source and docs
 *  live, so a bug report can say which version it is about and where to file it. */
export function AppFooter() {
  const [meta, setMeta] = useState<AppMeta | null>(null)
  const options = useSignInOptions()
  useEffect(() => {
    getMeta().then(setMeta).catch(() => {})
  }, [])

  return (
    <footer data-testid="app-footer"
            className="mt-10 flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-line px-4 py-3 text-xs text-ink-subtle">
      {meta && options && (
        <span data-testid="app-version" className="font-mono">
          <a href={`${options.source}/releases/tag/v${meta.version}`} target="_blank" rel="noreferrer" className={linkClass}>
            DeepLabel {meta.version}
          </a>
          {meta.commit && (
            <>
              {' · '}
              <a href={`${options.source}/commit/${meta.commit}`} target="_blank" rel="noreferrer" className={linkClass}>
                {meta.commit}
              </a>
            </>
          )}
        </span>
      )}
      {options?.operator && <OperatorMark operator={options.operator} />}
      <nav aria-label="About DeepLabel" className="ml-auto flex flex-wrap gap-x-4">
        <a href={`${DEEPLABEL}/blob/main/docs/FEATURES.md`} target="_blank" rel="noreferrer" className={linkClass}>Documentation</a>
        {options && <a href={options.source} target="_blank" rel="noreferrer" className={linkClass}>Source code</a>}
        <a href={`${DEEPLABEL}/issues/new`} target="_blank" rel="noreferrer" className={linkClass}>Report a problem</a>
      </nav>
    </footer>
  )
}
