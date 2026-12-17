import { test, expect } from '../helpers/test'
import { backendFetch, getJob, identity, moveJobToGroup, seedCompletedJob, shareGroup, uniqueName } from '../helpers/api'
import { seedSession, useSession } from '../helpers/session'

async function createWorkspaceAs(username: string, name: string): Promise<{ id: number; name: string }> {
  return backendFetch('/api/groups', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...identity(username, 'member') },
    body: JSON.stringify({ name }),
  })
}

async function groupRecord(groupId: number): Promise<{ id: number; shared_with: string[]; roles: Record<string, string> } | undefined> {
  const groups = await backendFetch('/api/groups') as { id: number; shared_with: string[]; roles: Record<string, string> }[]
  return groups.find((g) => g.id === groupId)
}

test.describe('Scenario: a Workspace Owner manages workspace members and roles', () => {
  test('the Members dialog finds people by name, assigns Manager/Editor/Viewer roles, and removes them', async ({ browser }) => {
    const stamp = Date.now()
    const mona = `mona-${stamp}`
    const ben = `ben-${stamp}`
    const lena = `lena-${stamp}`
    const monaSession = seedSession('member', mona)
    seedSession('member', ben)
    const lenaSession = seedSession('member', lena)
    const name = uniqueName('Kanzlei')
    const workspace = await createWorkspaceAs(mona, name)

    const monaContext = await browser.newContext()
    await useSession(monaContext, monaSession)
    const page = await monaContext.newPage()
    await page.goto('/')
    const section = page.locator(`[data-testid="list-section"][data-title="${name}"]`)
    await section.getByTestId('group-members').click()
    const dialog = page.getByRole('dialog', { name: `Members of "${name}"` })
    const member = (username: string) => dialog.locator(`[data-testid="member"][data-username="${username}"]`)
    await expect(member(mona).getByTestId('member-role')).toHaveText('Manager')

    const search = dialog.getByRole('combobox', { name: 'Add someone' })
    await search.fill(`-${stamp}`)
    const offered = dialog.getByRole('listbox', { name: 'People to add' }).getByRole('option')
    await expect(offered).toHaveCount(2)
    await expect(offered.nth(0)).toHaveAttribute('data-username', ben)
    await expect(offered.nth(1)).toHaveAttribute('data-username', lena)

    // Add Ben as Editor (default) then change to Viewer
    await offered.nth(0).click()
    await expect(dialog.getByTestId(`role-select-${ben}`)).toHaveValue('editor')
    await expect.poll(async () => (await groupRecord(workspace.id))?.shared_with).toEqual([ben, mona])
    await dialog.getByTestId(`role-select-${ben}`).selectOption('viewer')
    await expect.poll(async () => (await groupRecord(workspace.id))?.roles[ben]).toBe('viewer')

    // Add Lena directly as Editor
    await dialog.getByTestId('add-member-role').selectOption('editor')
    await search.fill(lena)
    await dialog.getByRole('listbox', { name: 'People to add' }).getByRole('option', { name: new RegExp(lena) }).click()
    await expect(dialog.getByTestId(`role-select-${lena}`)).toHaveValue('editor')
    await expect.poll(async () => (await groupRecord(workspace.id))?.shared_with).toEqual([ben, lena, mona])
    await search.fill(`-${stamp}`)
    await expect(dialog.getByRole('listbox', { name: 'People to add' })).toHaveCount(0)

    await member(ben).getByRole('button', { name: `Remove ${ben}` }).click()
    await expect(member(ben)).toHaveCount(0)
    await expect.poll(async () => (await groupRecord(workspace.id))?.shared_with).toEqual([lena, mona])
    await dialog.getByRole('button', { name: 'Done' }).click()
    await expect(section.getByTestId('group-shared')).toHaveText('2 members')

    // Lena is an Editor in the workspace, so she sees members count but no Members button.
    const lenaContext = await browser.newContext()
    await useSession(lenaContext, lenaSession)
    const lenaPage = await lenaContext.newPage()
    await lenaPage.goto('/')
    const lenaSection = lenaPage.locator(`[data-testid="list-section"][data-title="${name}"]`)
    await expect(lenaSection.getByTestId('group-shared')).toHaveText('2 members')
    await expect(lenaSection.getByTestId('group-members')).toHaveCount(0)
    await lenaContext.close()
    await monaContext.close()
  })
})

test.describe('Scenario: changes made faster than they save', () => {
  test('someone added while a removal is still saving is added too', async ({ browser }) => {
    const stamp = Date.now()
    const mona = `mona-${stamp}`
    const ben = `ben-${stamp}`
    const lena = `lena-${stamp}`
    const monaSession = seedSession('member', mona)
    seedSession('member', ben)
    seedSession('member', lena)
    const name = uniqueName('Kanzlei')
    const workspace = await createWorkspaceAs(mona, name)
    await shareGroup(workspace.id, [mona, ben], { [ben]: 'editor' })

    const monaContext = await browser.newContext()
    await useSession(monaContext, monaSession)
    const page = await monaContext.newPage()
    let slowed = false
    await page.route(`**/api/groups/${workspace.id}/share`, async (route) => {
      if (!slowed) {
        slowed = true
        await new Promise((resolve) => setTimeout(resolve, 1500))
      }
      await route.continue()
    })
    await page.goto('/')
    await page.locator(`[data-testid="list-section"][data-title="${name}"]`).getByTestId('group-members').click()
    const dialog = page.getByRole('dialog', { name: `Members of "${name}"` })
    const member = (username: string) => dialog.locator(`[data-testid="member"][data-username="${username}"]`)

    await member(ben).getByRole('button', { name: `Remove ${ben}` }).click()
    await dialog.getByRole('combobox', { name: 'Add someone' }).fill(lena)
    await dialog.getByRole('option', { name: new RegExp(lena) }).click()

    await expect.poll(async () => (await groupRecord(workspace.id))?.shared_with).toEqual([lena, mona])
    await expect(dialog.getByTestId(`role-select-${lena}`)).toHaveValue('editor')
    await expect(member(ben)).toHaveCount(0)
    await monaContext.close()
  })
})

test.describe('Scenario: per-dataset overrides and direct shares', () => {
  test('a workspace member can be overridden up/down on one dataset, and an outsider shared directly',
    async ({ browser }) => {
    const stamp = Date.now()
    const mona = `mona-${stamp}`
    const lena = `lena-${stamp}`
    const rita = `rita-${stamp}`
    const monaSession = seedSession('member', mona)
    seedSession('member', lena)
    seedSession('member', rita)
    const workspace = await createWorkspaceAs(mona, uniqueName('Pfarre'))
    await shareGroup(workspace.id, [mona, lena], { [lena]: 'viewer' })
    const name = uniqueName('Brief 1912')
    const jobId = await seedCompletedJob(name, 1)
    await moveJobToGroup(jobId, workspace.id)

    const monaContext = await browser.newContext()
    await useSession(monaContext, monaSession)
    const page = await monaContext.newPage()
    await page.goto('/')
    const card = page.getByTestId('job-card').filter({ hasText: name })
    await card.getByTestId('job-menu').click()
    await card.getByRole('button', { name: 'Members…' }).click()
    const dialog = page.getByRole('dialog', { name: `Members of "${name}"` })
    const throughWorkspace = dialog.getByTestId('members-through-workspace')
    const givenAlone = dialog.getByTestId('members-given-alone')
    const member = (username: string) => dialog.locator(`[data-testid="member"][data-username="${username}"]`)

    // Owner listed apart
    await expect(dialog.getByTestId('members-creator').getByTestId('member'))
      .toHaveAttribute('data-username', 'e2e-seeder')
    await expect(dialog.getByTestId('members-creator').getByTestId('member-role')).toHaveText('Manager (owner)')

    // Workspace member Lena starts as Viewer and is overridden UP to Editor on this dataset
    const lenaRole = throughWorkspace.getByTestId(`role-select-${lena}`)
    await expect(lenaRole).toHaveValue('viewer')
    await lenaRole.selectOption('editor')
    await expect.poll(async () => (await getJob(jobId)).roles).toEqual({ [lena]: 'editor' })
    const asLena = await backendFetch(`/api/jobs/${jobId}?pages=false`, { headers: identity(lena, 'member') })
    expect([asLena.my_role, asLena.shared_with]).toEqual(['editor', []])

    // Rita is outside the workspace: shared directly as Viewer, then removed
    await dialog.getByTestId('add-member-role').selectOption('viewer')
    await dialog.getByRole('combobox', { name: 'Add someone' }).fill(rita)
    await dialog.getByRole('option', { name: new RegExp(rita) }).click()
    await expect(givenAlone.getByTestId(`role-select-${rita}`)).toHaveValue('viewer')
    await expect.poll(async () => (await getJob(jobId)).shared_with).toEqual([rita])

    await member(rita).getByRole('button', { name: `Remove ${rita}` }).click()
    await expect(member(rita)).toHaveCount(0)
    await expect.poll(async () => (await getJob(jobId)).shared_with).toEqual([])
    expect((await getJob(jobId)).roles).toEqual({ [lena]: 'editor' })
    await monaContext.close()
  })
})
