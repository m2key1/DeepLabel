import type { AccountRole, EffectiveRole, ResourceRole, Role } from '../api'

/** Global account roles, highest first, as the admin page lists them. */
export const ACCOUNT_ROLES: AccountRole[] = ['admin', 'member']

/** Per-workspace and per-dataset roles, highest first. */
export const RESOURCE_ROLES: ResourceRole[] = ['manager', 'editor', 'viewer']

/** Alias kept for admin views listing global account roles. */
export const ROLES: AccountRole[] = ACCOUNT_ROLES

const RESOURCE_ORDER: EffectiveRole[] = ['admin', 'manager', 'editor', 'viewer']

export const ROLE_LABEL: Record<Role, string> = {
  admin: 'Admin',
  member: 'Member',
  manager: 'Manager',
  editor: 'Editor',
  viewer: 'Viewer',
}

export const ROLE_DESCRIPTION: Record<Role, string> = {
  admin: 'Everything, everywhere, including people and instance settings',
  member: 'Creates datasets in their Sandbox, creates workspaces, and holds per-resource roles',
  manager: 'Manages members, roles, page assignments, dataset moves and deletions',
  editor: 'Edits text, layout, lines and entities, checks lines, signs off pages, runs models and exports',
  viewer: 'Opens pages, text, entities and results, and changes nothing',
}

/** Whether someone with resource/effective `role` may do what `least` may. */
export function reaches(role: EffectiveRole | Role | undefined, least: EffectiveRole): boolean {
  if (role === undefined || role === 'member') return false
  return RESOURCE_ORDER.indexOf(role) <= RESOURCE_ORDER.indexOf(least)
}
