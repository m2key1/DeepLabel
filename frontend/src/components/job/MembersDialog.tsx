import { useEffect, useId, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import {
  getUserNames, inviteUser, listPendingInvitations, revokeInvitation, shareGroup, shareJob,
} from '../../api'
import type { Group, Invitation, Job, PendingInvitation, ResourceRole, UserName } from '../../api'
import { useAuth } from '../../auth'
import { RESOURCE_ROLES, ROLE_LABEL } from '../../lib/roles'
import { Modal, modalBtn, modalPrimaryBtn } from '../Modal'
import { Avatar } from '../ui/Avatar'
import { Button } from '../ui/Button'
import { Select, controlClass } from '../ui/Field'
import { PasswordLinkBox } from '../users/PasswordLinkBox'

export type MembersTarget = { kind: 'workspace'; group: Group } | { kind: 'dataset'; job: Job; group?: Group }

// Enough to pick from while typing; more means the name is not typed far enough yet.
const SHOWN_MATCHES = 6
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/

type People = { members: string[]; roles: Record<string, ResourceRole> }

const heading = 'mb-1 mt-4 text-xs font-semibold uppercase tracking-wide text-ink-subtle'

interface MembersDialogProps {
  target: MembersTarget
  onClose: () => void
  /** After each saved change, so the list behind the dialog shows it at once. */
  onChanged: () => void
  /** Optional shortcut for moving a Sandbox dataset into a workspace. */
  onMoveInstead?: () => void
  /** Hand the workspace to someone else, offered to its owner and admins. */
  onTransfer?: () => void
}

/** Who belongs to a workspace or reaches one dataset, with per-member Manager / Editor / Viewer
 *  roles, two-way per-dataset overrides for workspace members, and self-service email invites. */
export function MembersDialog({ target, onClose, onChanged, onMoveInstead, onTransfer }: MembersDialogProps) {
  const { user, isAdmin, can, invitations: invitesEnabled } = useAuth()
  const job = target.kind === 'dataset' ? target.job : null
  const group = target.group
  const isSandbox = !!job && !!group?.sandbox_of
  const title = `Members of "${job ? job.name : group!.name}"`
  const canInvite = invitesEnabled && can('invite')

  const [accounts, setAccounts] = useState<Map<string, UserName> | null>(null)
  const [invited, setInvited] = useState<Set<string>>(new Set())
  const [pendingInvites, setPendingInvites] = useState<PendingInvitation[]>([])
  const [members, setMembers] = useState<string[]>(job ? job.shared_with : group!.shared_with)
  const [roles, setRoles] = useState<Record<string, ResourceRole>>(
    job ? (job.roles ?? {}) : (group?.roles ?? {}),
  )
  const [createdInvite, setCreatedInvite] = useState<(Invitation & { email: string; role: ResourceRole }) | null>(null)
  const [infoNote, setInfoNote] = useState<string | null>(null)
  const [inviting, setInviting] = useState(false)

  // Each change is worked out from what the one before it saved, in the order they were made,
  // so one made while another is still saving is neither lost nor undoes it.
  const saved = useRef<People>({ members, roles })
  const queue = useRef(Promise.resolve())
  const [saving, setSaving] = useState(0)
  const busy = saving > 0 || inviting
  const [error, setError] = useState<string | null>(null)

  const refreshInvites = () => {
    if (!canInvite) return
    listPendingInvitations()
      .then((r) => setPendingInvites(r.invitations))
      .catch(() => undefined)
  }

  useEffect(() => {
    getUserNames()
      .then((r) => {
        setAccounts(new Map(r.users.map((u) => [u.username, u])))
        setInvited(new Set(r.invited ?? []))
      })
      .catch((e: Error) => setError(e.message))
    if (canInvite) {
      listPendingInvitations()
        .then((r) => setPendingInvites(r.invitations))
        .catch(() => undefined)
    }
  }, [canInvite])

  const workspaceRoles: Record<string, ResourceRole> = (!isSandbox && group?.roles) ? group.roles : {}

  const save = (change: (now: People) => People) => {
    setSaving((n) => n + 1)
    queue.current = queue.current.then(async () => {
      setError(null)
      try {
        const wanted = change(saved.current)
        if (job) {
          const answer = await shareJob(job.id, wanted.members, wanted.roles)
          saved.current = { members: answer.shared_with, roles: answer.roles }
        } else {
          const answer = await shareGroup(group!.id, wanted.members, wanted.roles)
          saved.current = { members: answer.shared_with, roles: answer.roles }
        }
        setMembers(saved.current.members)
        setRoles(saved.current.roles)
        onChanged()
      } catch (e) {
        setError((e as Error).message)
      } finally {
        setSaving((n) => n - 1)
      }
    })
  }

  const add = (username: string, role: ResourceRole) => {
    setInfoNote(null)
    save((now) => ({
      members: now.members.includes(username) ? now.members : [...now.members, username],
      roles: { ...now.roles, [username]: role },
    }))
  }

  const remove = (username: string) => {
    if (!job && username === user && !isAdmin
        && !confirm(`Leave "${group!.name}"? You will no longer see it or its datasets, apart from those you created.`)) {
      return
    }
    save((now) => {
      const nextRoles = { ...now.roles }
      delete nextRoles[username]
      return { members: now.members.filter((m) => m !== username), roles: nextRoles }
    })
  }

  const setDirectOrWorkspaceRole = (username: string, role: ResourceRole) => {
    save((now) => ({ ...now, roles: { ...now.roles, [username]: role } }))
  }

  const setOverrideRole = (username: string, role: ResourceRole) => {
    const inherited = workspaceRoles[username] ?? 'editor'
    save((now) => {
      const nextRoles = { ...now.roles }
      if (role === inherited) delete nextRoles[username]
      else nextRoles[username] = role
      return { ...now, roles: nextRoles }
    })
  }

  const clearOverride = (username: string) => {
    save((now) => {
      const nextRoles = { ...now.roles }
      delete nextRoles[username]
      return { ...now, roles: nextRoles }
    })
  }

  const inviteByEmail = async (email: string, role: ResourceRole) => {
    const clean = email.trim().toLowerCase()
    setInviting(true)
    setError(null)
    setInfoNote(null)
    setCreatedInvite(null)
    try {
      const invitation = await inviteUser(clean, '', 'member')
      add(invitation.username, role)
      if (invitation.link) {
        setCreatedInvite({ ...invitation, email: clean, role })
        setInvited((prev) => new Set([...prev, invitation.username]))
        refreshInvites()
      } else if (invitation.known) {
        setInfoNote(`Added existing account ${invitation.username} as ${ROLE_LABEL[role]}.`)
      }
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setInviting(false)
    }
  }

  const handleRevoke = async (email: string) => {
    setError(null)
    try {
      await revokeInvitation(email)
      setPendingInvites((prev) => prev.filter((p) => p.email.toLowerCase() !== email.toLowerCase()))
      setInvited((prev) => {
        const next = new Set(prev)
        next.delete(email.toLowerCase())
        return next
      })
      if (createdInvite?.email === email.toLowerCase()) setCreatedInvite(null)
    } catch (e) {
      setError((e as Error).message)
    }
  }

  // People reaching the dataset through its workspace (excluding Sandbox and direct members).
  const throughWorkspace = (job && !isSandbox)
    ? (group?.shared_with ?? []).filter((m) => !members.includes(m))
    : []
  // Whoever created the dataset owns and manages it, even if outside its workspace.
  const creatorApart = job && !members.includes(job.owner) && !throughWorkspace.includes(job.owner) ? job.owner : null
  const listed = new Set([...members, ...throughWorkspace, ...(job ? [job.owner] : [])])
  const candidates = accounts
    ? [...accounts.values()].filter((a) => !listed.has(a.username)).sort((a, b) => nameOf(a).localeCompare(nameOf(b)))
    : []

  const pendingByEmail = new Map(pendingInvites.map((p) => [p.username.toLowerCase(), p]))

  const roleCell = (username: string, viaWorkspace: boolean): ReactNode => {
    const account = accounts?.get(username)
    if (!accounts) return <span className="text-xs text-ink-subtle">…</span>
    if (job && username === job.owner) {
      return (
        <span data-testid="member-role" className="text-xs text-ink-muted" title="The owner always manages their dataset">
          Manager (owner)
        </span>
      )
    }
    if (!job && username === group?.owner) {
      return (
        <span data-testid="member-role" className="text-xs text-ink-muted" title="The owner always manages their workspace">
          Manager
        </span>
      )
    }
    if (account?.role === 'admin') {
      return (
        <span data-testid="member-role" className="text-xs text-ink-muted" title="Admins have full access everywhere">
          Admin
        </span>
      )
    }
    if (viaWorkspace) {
      const inherited = workspaceRoles[username] ?? 'editor'
      const effective = roles[username] ?? inherited
      return (
        <Select size="xs" aria-label={`Role of ${username} on this dataset`} disabled={busy}
                data-testid={`role-select-${username}`}
                value={effective}
                onChange={(e) => setOverrideRole(username, e.target.value as ResourceRole)}>
          {RESOURCE_ROLES.map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
        </Select>
      )
    }
    const current = roles[username] ?? 'editor'
    return (
      <Select size="xs"
              aria-label={`Role of ${username} on this ${job ? 'dataset' : 'workspace'}`}
              data-testid={`role-select-${username}`}
              disabled={busy}
              value={current}
              onChange={(e) => setDirectOrWorkspaceRole(username, e.target.value as ResourceRole)}>
        {RESOURCE_ROLES.map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
      </Select>
    )
  }

  const noteFor = (username: string, viaWorkspace: boolean): string | undefined => {
    const account = accounts?.get(username)
    const parts: string[] = []
    if (!account) {
      parts.push(invited.has(username) || pendingByEmail.has(username.toLowerCase())
        ? 'Invited, not signed in yet'
        : 'No active account')
    }
    if (viaWorkspace) {
      const inherited = workspaceRoles[username] ?? 'editor'
      if (roles[username] && roles[username] !== inherited) {
        parts.push(`Workspace: ${ROLE_LABEL[inherited]} (overridden)`)
      } else {
        parts.push('From workspace')
      }
    }
    return parts.length ? parts.join(' · ') : undefined
  }

  const ownsWorkspace = (username: string) => !job && username === group?.owner
  const row = (username: string, removable: boolean, viaWorkspace = false) => {
    const pending = pendingByEmail.get(username.toLowerCase())
    const inherited = workspaceRoles[username] ?? 'editor'
    const canReset = viaWorkspace && username !== job?.owner && accounts?.get(username)?.role !== 'admin'
      && roles[username] !== undefined && roles[username] !== inherited
    return (
      <MemberRow key={username} username={username} account={accounts?.get(username)} note={noteFor(username, viaWorkspace)}>
        {roleCell(username, viaWorkspace)}
        <span className="flex w-16 justify-end gap-1">
          {ownsWorkspace(username)
            ? <span data-testid="member-owner" className="px-2 text-xs text-ink-subtle">Owner</span>
            : removable ? (
              <Button variant="ghost" size="xs" aria-label={`Remove ${username}`} disabled={busy}
                      onClick={() => remove(username)}>
                Remove
              </Button>
            ) : canReset ? (
              <Button variant="ghost" size="xs" data-testid={`reset-role-${username}`} disabled={busy}
                      title={`Reset to workspace role (${ROLE_LABEL[inherited]})`}
                      onClick={() => clearOverride(username)}>
                Reset
              </Button>
            ) : pending && (
              <Button variant="ghost" size="xs" aria-label={`Revoke invite for ${pending.email}`} disabled={busy}
                      onClick={() => void handleRevoke(pending.email)}>
                Revoke
              </Button>
            )}
        </span>
      </MemberRow>
    )
  }

  const relevantPending = pendingInvites.filter((p) => members.includes(p.username))

  return (
    <Modal title={title} onClose={onClose}>
      <p className="mb-3 text-sm text-ink-muted">
        {job
          ? isSandbox
            ? 'This dataset is in a Sandbox. Anyone you add here sees only this dataset under Shared with you - your Sandbox stays private.'
            : `Direct members open only this dataset without seeing the rest of ${group?.name ?? 'its workspace'}. `
              + 'You can also override any workspace member\'s role up or down for this dataset.'
          : 'Everyone here reaches every dataset in this workspace at their workspace role, unless overridden on a dataset.'}
      </p>
      <AddSomeone
        candidates={candidates}
        listed={listed}
        loading={!accounts && !error}
        busy={busy}
        canInvite={canInvite}
        onAdd={(account, role) => add(account.username, role)}
        onInvite={(email, role) => void inviteByEmail(email, role)}
      />
      {createdInvite && createdInvite.link && (
        <div data-testid="members-invite-link" className="mt-3">
          <PasswordLinkBox
            link={{ link: createdInvite.link, valid_days: createdInvite.valid_days }}
            onDismiss={() => setCreatedInvite(null)}
            note={`Invite link for ${createdInvite.email} (${ROLE_LABEL[createdInvite.role]}). Send it yourself - nothing is emailed.`}
          />
        </div>
      )}
      {infoNote && <p data-testid="members-info" className="mt-2 text-xs text-ok">{infoNote}</p>}
      {job ? (
        <>
          <h3 className={heading}>Shared directly</h3>
          <ul data-testid="members-given-alone" className="divide-y divide-line">
            {members.length ? members.map((m) => row(m, true, false))
              : <li className="py-1.5 text-sm text-ink-subtle">Nobody yet.</li>}
          </ul>
          {creatorApart && (
            <>
              <h3 className={heading}>Owner</h3>
              <ul data-testid="members-creator" className="divide-y divide-line">{row(creatorApart, false, false)}</ul>
            </>
          )}
          {group && !isSandbox && (
            <>
              <h3 className={heading}>Through workspace {group.name}</h3>
              <ul data-testid="members-through-workspace" className="divide-y divide-line">
                {throughWorkspace.map((m) => row(m, false, true))}
              </ul>
            </>
          )}
        </>
      ) : (
        <ul className="mt-3 divide-y divide-line">{members.map((m) => row(m, true, false))}</ul>
      )}
      {relevantPending.length > 0 && (
        <div data-testid="members-pending-invites" className="mt-3 border-t border-line pt-2">
          <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-ink-subtle">Pending invite links</h3>
          <ul className="space-y-1">
            {relevantPending.map((inv) => (
              <li key={inv.email} className="flex items-center justify-between gap-2 text-xs text-ink-muted">
                <span className="truncate">{inv.email}</span>
                <Button variant="ghost" size="xs" data-testid={`revoke-invite-${inv.email}`}
                        onClick={() => void handleRevoke(inv.email)}>
                  Revoke link
                </Button>
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className="mt-4 flex items-center justify-end gap-3">
        {error && <p role="alert" className="mr-auto text-sm text-danger">{error}</p>}
        {isSandbox && onMoveInstead && (
          <button onClick={onMoveInstead} className={`${error ? '' : 'mr-auto'} ${modalBtn}`}>
            Move to a workspace…
          </button>
        )}
        {!job && onTransfer && (
          <span className={`${error ? '' : 'mr-auto'} flex items-center gap-2 text-xs text-ink-subtle`}>
            Owned by {group!.owner}
            <button data-testid="members-transfer" onClick={onTransfer} className={modalBtn}>Transfer ownership…</button>
          </span>
        )}
        <button onClick={onClose} className={modalPrimaryBtn}>Done</button>
      </div>
    </Modal>
  )
}

function MemberRow({ username, account, note, children }: {
  username: string
  account?: UserName
  note?: string
  children: ReactNode
}) {
  return (
    <li data-testid="member" data-username={username} className="flex items-center gap-2 py-1.5">
      <Avatar name={username} displayName={account?.display_name} size="sm" />
      <span className="flex min-w-0 flex-1 flex-col">
        <PersonName username={username} displayName={account?.display_name} />
        {note && <span className="truncate text-xs text-ink-subtle">{note}</span>}
      </span>
      <span className="flex shrink-0 items-center gap-2">{children}</span>
    </li>
  )
}

function nameOf(account: UserName): string {
  return (account.display_name || account.username).toLowerCase()
}

function PersonName({ username, displayName }: { username: string; displayName?: string }) {
  const shown = displayName || username
  return (
    <span className="min-w-0 truncate text-sm">
      {shown}
      {shown !== username && <span className="ml-1.5 text-xs text-ink-subtle">{username}</span>}
    </span>
  )
}

/** Search field to add existing accounts (with chosen role) or invite a brand-new email. */
function AddSomeone({ candidates, listed, loading, busy, canInvite, onAdd, onInvite }: {
  candidates: UserName[]
  listed: Set<string>
  loading: boolean
  busy: boolean
  canInvite: boolean
  onAdd: (account: UserName, role: ResourceRole) => void
  onInvite: (email: string, role: ResourceRole) => void
}) {
  const [query, setQuery] = useState('')
  const [role, setRole] = useState<ResourceRole>('editor')
  const [active, setActive] = useState(0)
  const listId = useId()
  const typed = query.trim().toLowerCase()
  const matches = typed
    ? candidates.filter((a) => a.username.toLowerCase().includes(typed) || a.display_name.toLowerCase().includes(typed))
    : []
  const shown = matches.slice(0, SHOWN_MATCHES)
  const isNewEmail = canInvite && EMAIL_RE.test(typed) && !listed.has(typed) && matches.length === 0

  const pick = (account: UserName) => {
    onAdd(account, role)
    setQuery('')
    setActive(0)
  }

  const submitInvite = () => {
    if (!isNewEmail || busy) return
    onInvite(typed, role)
    setQuery('')
    setActive(0)
  }

  return (
    <div>
      <div className="flex items-center gap-2">
        <input
          role="combobox"
          aria-label="Add someone"
          aria-expanded={shown.length > 0}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={shown.length ? `${listId}-${active}` : undefined}
          placeholder={loading ? 'Loading people…' : canInvite ? 'Add someone by name or invite by email' : 'Add someone: type a name'}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value)
            setActive(0)
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown' && shown.length) {
              e.preventDefault()
              setActive((a) => Math.min(a + 1, shown.length - 1))
            } else if (e.key === 'ArrowUp' && shown.length) {
              e.preventDefault()
              setActive((a) => Math.max(a - 1, 0))
            } else if (e.key === 'Enter') {
              if (shown[active]) {
                e.preventDefault()
                pick(shown[active])
              } else if (isNewEmail) {
                e.preventDefault()
                submitInvite()
              }
            } else if (e.key === 'Escape' && query) {
              e.preventDefault()
              setQuery('')
            }
          }}
          className={controlClass('md', 'min-w-0 flex-1')}
        />
        <Select size="md" aria-label="Role for added person" data-testid="add-member-role"
                value={role} disabled={busy} onChange={(e) => setRole(e.target.value as ResourceRole)}>
          {RESOURCE_ROLES.map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
        </Select>
      </div>
      {typed && !loading && (shown.length ? (
        <div className="mt-1 overflow-hidden rounded border border-line">
          <ul id={listId} role="listbox" aria-label="People to add">
            {shown.map((account, i) => (
              <li key={account.username} id={`${listId}-${i}`} role="option" aria-selected={i === active}
                  data-username={account.username}
                  onMouseDown={(e) => e.preventDefault()}
                  onMouseEnter={() => setActive(i)}
                  onClick={() => pick(account)}
                  className={`flex cursor-pointer items-center gap-2 px-2 py-1.5 ${i === active ? 'bg-raised' : ''}`}>
                <Avatar name={account.username} displayName={account.display_name} size="sm" />
                <PersonName username={account.username} displayName={account.display_name} />
                <span className="ml-auto shrink-0 text-xs text-ink-subtle">Add as {ROLE_LABEL[role]}</span>
              </li>
            ))}
          </ul>
          {matches.length > shown.length && (
            <p className="border-t border-line px-2 py-1 text-xs text-ink-subtle">
              {matches.length - shown.length} more: type more of the name.
            </p>
          )}
        </div>
      ) : isNewEmail ? (
        <div className="mt-2 flex items-center justify-between gap-2 rounded border border-line bg-raised px-2.5 py-2">
          <span className="truncate text-xs text-ink-muted">
            No account for <strong className="text-ink">{typed}</strong> yet.
          </span>
          <Button variant="primary" size="xs" data-testid="invite-email-btn" disabled={busy} onClick={submitInvite}>
            Invite as {ROLE_LABEL[role]}
          </Button>
        </div>
      ) : (
        <p className="mt-1 text-xs text-ink-subtle">
          Nobody else to add matches &quot;{query.trim()}&quot;.
          {canInvite ? ' Enter an email address to invite someone new.' : ''}
        </p>
      ))}
    </div>
  )
}
