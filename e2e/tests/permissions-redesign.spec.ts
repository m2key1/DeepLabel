import { test, expect } from '../helpers/test'
import {
  backendFetch, createJob, getJob, identity, moveJobToGroup, shareGroup, uniqueName, waitForJobStatus,
} from '../helpers/api'
import { seedSession, useSession } from '../helpers/session'
import { signInSite, signedInPage } from '../helpers/signIn'

const ROOT = 'root@example.org'
const ROOT_PASSWORD = 'copper willow tandem fjord'

test.describe('Permissions redesign: Sandbox sharing, two-way overrides, workspace rules', () => {
  test('a Member shares a Sandbox dataset directly as Viewer/Editor and overrides Workspace roles two ways',
    async ({ browser }) => {
    const stamp = Date.now()
    const alice = `alice-${stamp}`
    const bob = `bob-${stamp}`
    const carol = `carol-${stamp}`
    const dan = `dan-${stamp}`
    const aliceSession = seedSession('member', alice)
    const bobSession = seedSession('member', bob)
    const carolSession = seedSession('member', carol)
    const danSession = seedSession('member', dan)

    // 1. Alice creates a dataset in her Sandbox and shares it directly with Bob (Viewer) & Carol (Editor)
    const sandboxName = uniqueName('Sandbox Direct')
    const sandboxJobId = await createJob(sandboxName, 1, undefined, identity(alice, 'member'))
    await waitForJobStatus(sandboxJobId, 'done')

    const aliceCtx = await browser.newContext()
    await useSession(aliceCtx, aliceSession)
    const alicePage = await aliceCtx.newPage()
    await alicePage.goto('/')

    const sandboxCard = alicePage.getByTestId('job-card').filter({ hasText: sandboxName })
    await sandboxCard.getByTestId('job-menu').click()
    await sandboxCard.getByRole('button', { name: 'Members…' }).click()
    const dialog = alicePage.getByRole('dialog', { name: `Members of "${sandboxName}"` })

    await dialog.getByTestId('add-member-role').selectOption('viewer')
    await dialog.getByRole('combobox', { name: 'Add someone' }).fill(bob)
    await dialog.getByRole('option', { name: new RegExp(bob) }).click()
    await expect(dialog.getByTestId(`role-select-${bob}`)).toHaveValue('viewer')

    await dialog.getByTestId('add-member-role').selectOption('editor')
    await dialog.getByRole('combobox', { name: 'Add someone' }).fill(carol)
    await dialog.getByRole('option', { name: new RegExp(carol) }).click()
    await expect(dialog.getByTestId(`role-select-${carol}`)).toHaveValue('editor')
    await dialog.getByRole('button', { name: 'Done' }).click()

    await expect.poll(async () => (await getJob(sandboxJobId)).roles).toEqual({
      [bob]: 'viewer', [carol]: 'editor',
    })

    // Bob sees it under Shared with you and is read-only
    const bobCtx = await browser.newContext()
    await useSession(bobCtx, bobSession)
    const bobPage = await bobCtx.newPage()
    await bobPage.goto('/')
    await expect(bobPage.locator('[data-testid="list-section"][data-title="Shared with you"]')
      .getByTestId('job-card').filter({ hasText: sandboxName })).toHaveCount(1)
    await bobPage.goto(`/jobs/${sandboxJobId}`)
    await expect(bobPage.getByTestId('dataset-run')).toHaveCount(0)

    // 2. Alice creates a Workspace, adds Bob (Viewer), Carol (Editor), Dan (co-Manager)
    const wsName = uniqueName('Archive WS')
    const ws = await backendFetch('/api/groups', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...identity(alice, 'member') },
      body: JSON.stringify({ name: wsName }),
    }) as { id: number }
    await shareGroup(ws.id, [alice, bob, carol, dan], {
      [bob]: 'viewer', [carol]: 'editor', [dan]: 'manager',
    })

    // Co-Manager Dan sees Rename & Members… on the workspace, but NOT Delete (Owner/Admin only)
    const danCtx = await browser.newContext()
    await useSession(danCtx, danSession)
    const danPage = await danCtx.newPage()
    await danPage.goto('/')
    const danWsHeader = danPage.locator(`[data-testid="list-section"][data-title="${wsName}"]`)
      .getByTestId('section-header')
    await expect(danWsHeader.getByTestId('group-members')).toBeVisible()
    await expect(danWsHeader.getByRole('button', { name: 'Rename' })).toBeVisible()
    await expect(danWsHeader.getByRole('button', { name: 'Delete' })).toHaveCount(0)
    await expect(danWsHeader.getByTestId('new-dataset-in')).toBeVisible()

    // Editor Carol does NOT see the '+' (new dataset in workspace) button
    const carolCtx = await browser.newContext()
    await useSession(carolCtx, carolSession)
    const carolPage = await carolCtx.newPage()
    await carolPage.goto('/')
    const carolWsHeader = carolPage.locator(`[data-testid="list-section"][data-title="${wsName}"]`)
      .getByTestId('section-header')
    await expect(carolWsHeader.getByTestId('new-dataset-in')).toHaveCount(0)

    // 3. Two-way override on a dataset in the Workspace: Bob Viewer -> Editor, Carol Editor -> Viewer, then Reset
    const wsJobName = uniqueName('WS Volume')
    const wsJobId = await createJob(wsJobName, 1, undefined, identity(alice, 'member'))
    await waitForJobStatus(wsJobId, 'done')
    await moveJobToGroup(wsJobId, ws.id)

    await alicePage.reload()
    const wsCard = alicePage.getByTestId('job-card').filter({ hasText: wsJobName })
    await wsCard.getByTestId('job-menu').click()
    await wsCard.getByRole('button', { name: 'Members…' }).click()
    const wsDialog = alicePage.getByRole('dialog', { name: `Members of "${wsJobName}"` })
    const through = wsDialog.getByTestId('members-through-workspace')

    await through.getByTestId(`role-select-${bob}`).selectOption('editor')
    await through.getByTestId(`role-select-${carol}`).selectOption('viewer')
    await expect(through.getByTestId(`reset-role-${bob}`)).toBeVisible()
    await expect(through.getByTestId(`reset-role-${carol}`)).toBeVisible()

    await expect.poll(async () =>
      (await backendFetch(`/api/jobs/${wsJobId}?pages=false`, { headers: identity(bob, 'member') })).my_role,
    ).toBe('editor')
    await expect.poll(async () =>
      (await backendFetch(`/api/jobs/${wsJobId}?pages=false`, { headers: identity(carol, 'member') })).my_role,
    ).toBe('viewer')

    // Reset Carol back to workspace role (Editor)
    await through.getByTestId(`reset-role-${carol}`).click()
    await expect(through.getByTestId(`reset-role-${carol}`)).toHaveCount(0)
    await expect.poll(async () =>
      (await backendFetch(`/api/jobs/${wsJobId}?pages=false`, { headers: identity(carol, 'member') })).my_role,
    ).toBe('editor')

    await aliceCtx.close()
    await bobCtx.close()
    await carolCtx.close()
    await danCtx.close()
  })
})

test.describe('Permissions redesign: Member self-service email invitation inside MembersDialog', () => {
  test.use({ storageState: { cookies: [], origins: [] } })

  test('a Member invites a brand-new email directly from MembersDialog, who signs in with the chosen role',
    async ({ browser }) => {
    const site = await signInSite()
    const stamp = Date.now()
    const ownerEmail = `owner-${stamp}@example.org`
    const inviteeEmail = `guest-${stamp}@example.org`

    // Admin invites ownerEmail as a Member so they have a real Authentik-backed session on signInSite
    const admin = await signedInPage(browser, ROOT, ROOT_PASSWORD)
    await admin.goto(`${site}/admin`)
    const inviteBox = admin.getByTestId('invite-person')
    await inviteBox.getByRole('textbox', { name: 'Email' }).fill(ownerEmail)
    await inviteBox.getByTestId('invite-role').selectOption('member')
    await inviteBox.getByRole('button', { name: 'Create link' }).click()
    const ownerLink = await admin.getByTestId('password-link-url').textContent()
    expect(ownerLink).toContain('/set-password?token=')
    const ownerToken = new URL(ownerLink!.trim()).searchParams.get('token')!

    const ownerCtx = await browser.newContext()
    const ownerPage = await ownerCtx.newPage()
    await ownerPage.goto(`${site}/set-password?token=${ownerToken}`)
    await ownerPage.getByTestId('new-password').fill('silver cedar brook lantern')
    await ownerPage.getByTestId('new-password-repeat').fill('silver cedar brook lantern')
    await ownerPage.getByTestId('set-password-submit').click()
    await expect(ownerPage).toHaveURL(`${site}/`)

    // Owner creates a dataset in their Sandbox and invites guest email directly from MembersDialog as Viewer
    const dsName = uniqueName('SelfService Invite DS')
    const jobId = await createJob(dsName, 1, undefined, identity(ownerEmail, 'member'))
    await waitForJobStatus(jobId, 'done')

    await ownerPage.reload()
    const card = ownerPage.getByTestId('job-card').filter({ hasText: dsName })
    await card.getByTestId('job-menu').click()
    await card.getByRole('button', { name: 'Members…' }).click()
    const dialog = ownerPage.getByRole('dialog', { name: `Members of "${dsName}"` })
    await dialog.getByTestId('add-member-role').selectOption('viewer')
    await dialog.getByRole('combobox', { name: 'Add someone' }).fill(inviteeEmail)
    await dialog.getByTestId('invite-email-btn').click()

    await expect(dialog.getByTestId('members-invite-link')).toBeVisible()
    const guestLink = await dialog.getByTestId('password-link-url').textContent()
    expect(guestLink).toContain('/set-password?token=')
    const guestToken = new URL(guestLink!.trim()).searchParams.get('token')!

    // Invitee sets password and lands directly on DeepLabel seeing the shared dataset as Viewer
    const guestCtx = await browser.newContext()
    const guestPage = await guestCtx.newPage()
    await guestPage.goto(`${site}/set-password?token=${guestToken}`)
    await guestPage.getByTestId('new-password').fill('amber pebble forest mirror')
    await guestPage.getByTestId('new-password-repeat').fill('amber pebble forest mirror')
    await guestPage.getByTestId('set-password-submit').click()
    await expect(guestPage).toHaveURL(`${site}/`)
    await expect(guestPage.locator('[data-testid="list-section"][data-title="Shared with you"]')
      .getByTestId('job-card').filter({ hasText: dsName })).toHaveCount(1)

    await guestPage.goto(`${site}/jobs/${jobId}`)
    await expect(guestPage.getByTestId('dataset-run')).toHaveCount(0)

    await guestCtx.close()
    await ownerCtx.close()
    await admin.context().close()
  })
})
