import { useState } from 'react'
import { setJobGroup } from '../../api'
import type { Group, Job } from '../../api'
import { Modal, modalBtn, modalPrimaryBtn } from '../Modal'
import { filedIn, flatten, folderPath, folderTree } from './folders'

interface MoveToGroupDialogProps {
  job: Job
  groups: Group[]
  /** The groups the person may move datasets into. */
  targets: Group[]
  user: string
  onClose: () => void
  onMoved: () => void
  onError: (message: string) => void
}

const SANDBOX = ''
const TOP = ''

export function MoveToGroupDialog({ job, groups, targets, user, onClose, onMoved, onError }: MoveToGroupDialogProps) {
  const current = groups.find((g) => g.id === job.group_id)
  // A group the person may not move into still shows where the dataset is now.
  const options = current && !current.sandbox_of && !targets.includes(current) ? [current, ...targets] : targets
  const [target, setTarget] = useState(current && !current.sandbox_of ? String(current.id) : SANDBOX)
  const filed = filedIn(job, current)
  const [folder, setFolder] = useState(filed === null ? TOP : String(filed))
  const [busy, setBusy] = useState(false)
  const workspace = groups.find((g) => String(g.id) === target)
  const folders = workspace?.folders ?? []
  const sandbox = job.owner === user ? 'Your Sandbox' : `${job.owner}'s Sandbox`

  const move = async () => {
    setBusy(true)
    try {
      await setJobGroup(job.id, target === SANDBOX ? null : Number(target), folder === TOP ? null : Number(folder))
      onClose()
      onMoved()
    } catch (e) {
      onError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal title={`Move "${job.name}"`} onClose={onClose}>
      <p className="mb-3 text-sm text-ink-muted">
        Everyone in a workspace reaches its datasets at their workspace role. In a Sandbox, only the owner and people explicitly shared on the dataset can open it.
      </p>
      <select
        aria-label="Move to"
        value={target}
        onChange={(e) => {
          setTarget(e.target.value)
          setFolder(TOP)
        }}
        className="mb-4 w-full rounded border border-line-strong bg-surface px-2 py-1.5 text-sm focus-visible:border-accent focus:outline-none"
      >
        <option value={SANDBOX}>{sandbox}</option>
        {options.map((g) => (
          <option key={g.id} value={g.id}>
            {g.name}
          </option>
        ))}
      </select>
      {folders.length > 0 && workspace && (
        <select
          aria-label="Folder"
          value={folder}
          onChange={(e) => setFolder(e.target.value)}
          className="-mt-2 mb-4 w-full rounded border border-line-strong bg-surface px-2 py-1.5 text-sm focus-visible:border-accent focus:outline-none"
        >
          <option value={TOP}>The top of {workspace.name}</option>
          {flatten(folderTree(folders)).map(({ folder: f }) => (
            <option key={f.id} value={f.id}>{folderPath(folders, f.id)}</option>
          ))}
        </select>
      )}
      <div className="flex justify-end gap-2">
        <button onClick={onClose} className={modalBtn}>
          Cancel
        </button>
        <button onClick={move} disabled={busy} className={modalPrimaryBtn}>
          Move
        </button>
      </div>
    </Modal>
  )
}
