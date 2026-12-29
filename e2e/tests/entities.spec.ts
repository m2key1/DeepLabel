import { test, expect } from '../helpers/test'
import { backendFetch, identity, jobPageIds, seedDistinctPagesJob, uniqueName } from '../helpers/api'

const DEV = identity('dev', 'admin')

test.describe('Scenario: tagging named entities in the text (#38)', () => {
  test('tag spans across lines by click or shortcut, manage classes, and export TEI, JSON and BIO',
    async ({ page }) => {
      const jobId = await seedDistinctPagesJob(uniqueName('Entities Corpus'), 1, 77)
      const [pageId] = await jobPageIds(jobId)

      // Fetch the seeded lines and give two lines clean historical text.
      const pageJson = await backendFetch(`/api/jobs/${jobId}/transcript/pages/0`, { headers: DEV })
      const lines = pageJson.elements.flatMap((el: { lines: { id: number }[] }) => el.lines)
      expect(lines.length).toBeGreaterThanOrEqual(2)
      await backendFetch(`/api/lines/${lines[0].id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', ...DEV },
        body: JSON.stringify({ corrected_text: 'Herr Franz von Grill-', checked: true }),
      })
      await backendFetch(`/api/lines/${lines[1].id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', ...DEV },
        body: JSON.stringify({ corrected_text: 'parzer reiste nach Wien.', checked: true }),
      })

      await page.goto(`/jobs/${jobId}`)
      await page.locator('[data-testid="dataset-views"] a[data-view="entities"]').click()
      await expect(page.getByTestId('entities-page')).toBeVisible()
      await expect(page.getByTestId('entity-line').first()).toContainText('Franz von Grill-')

      // Select "Franz von Grill-" across line 0 and "parzer" on line 1, then press '1' (persName).
      await page.evaluate(() => {
        const lineEls = document.querySelectorAll('[data-entity-line-id]')
        const firstText = lineEls[0].querySelector('span')?.firstChild
        const secondText = lineEls[1].querySelector('span')?.firstChild
        if (!firstText || !secondText) throw new Error('missing text nodes')
        const range = document.createRange()
        range.setStart(firstText, 5)
        range.setEnd(secondText, 6)
        const sel = window.getSelection()!
        sel.removeAllRanges()
        sel.addRange(range)
      })
      await page.getByTestId('entities-text').dispatchEvent('mouseup')
      await expect(page.getByTestId('entity-selection-hint')).toContainText('Franz von Grill-')
      await page.keyboard.press('1')
      await expect(page.getByTestId('entity-row')).toHaveCount(1)
      await expect(page.getByTestId('entity-row').first()).toContainText('Franz von Grill-')

      // Select "Wien" on line 1 without dispatching mouseup (verifying selectionchange for iPad/touch)
      // and click placeName pill.
      await page.evaluate(() => {
        const lineEls = document.querySelectorAll('[data-entity-line-id]')
        const walkers: Text[] = []
        const walk = document.createTreeWalker(lineEls[1], NodeFilter.SHOW_TEXT)
        while (walk.nextNode()) walkers.push(walk.currentNode as Text)
        const wienNode = walkers.find((n) => (n.textContent ?? '').includes('Wien'))
        if (!wienNode) throw new Error('missing Wien node')
        const idx = wienNode.textContent!.indexOf('Wien')
        const range = document.createRange()
        range.setStart(wienNode, idx)
        range.setEnd(wienNode, idx + 4)
        const sel = window.getSelection()!
        sel.removeAllRanges()
        sel.addRange(range)
      })
      await expect(page.getByTestId('entity-selection-hint')).toContainText('Wien')
      await page.locator('[data-testid="entity-class-btn"][data-class="placeName"]').click()
      await expect(page.getByTestId('entity-row')).toHaveCount(2)

      // Filter by text query and by class, then clear.
      await page.getByTestId('entities-filter-query').fill('Wien')
      await expect(page.getByTestId('entity-row')).toHaveCount(1)
      await page.getByTestId('entities-filter-query').fill('')
      await expect(page.getByTestId('entity-row')).toHaveCount(2)

      // Undo and Redo the last entity creation.
      await page.getByTestId('entities-undo').click()
      await expect(page.getByTestId('entity-row')).toHaveCount(1)
      await page.getByTestId('entities-redo').click()
      await expect(page.getByTestId('entity-row')).toHaveCount(2)

      // Add a custom class in Classes modal.
      await page.getByTestId('entities-manage-classes').click()
      await page.getByTestId('entity-class-new-name').fill('currency')
      await page.getByTestId('entity-class-new-bio').fill('MONEY')
      await page.getByTestId('entity-class-add').click()
      await expect(page.locator('[data-testid="entity-class-btn"][data-class="currency"]')).toBeVisible()
      await page.getByTestId('entity-class-remove').last().click()
      await page.getByRole('dialog', { name: 'Delete the class "currency"?' })
        .getByRole('button', { name: 'Delete' }).click()
      await expect(page.locator('[data-testid="entity-class-btn"][data-class="currency"]')).toHaveCount(0)
      await expect.poll(async () => (await backendFetch(`/api/jobs/${jobId}/entities/classes`, { headers: DEV }))
        .classes.map((c: { name: string }) => c.name)).toEqual(
        ['persName', 'placeName', 'orgName', 'roleName', 'date', 'term'])
      await page.getByRole('button', { name: 'Close' }).click()

      // Verify TEI, JSON, and BIO exports all carry the tagged entities.
      const teiRes = await page.request.get(`/api/jobs/${jobId}/entities/export?format=tei`)
      expect(teiRes.status()).toBe(200)
      const teiXml = await teiRes.text()
      expect(teiXml).toContain('<persName>Franz von Grill-<lb/>')
      expect(teiXml).toContain('<placeName>Wien</placeName>')

      const jsonRes = await page.request.get(`/api/jobs/${jobId}/entities/export?format=json`)
      expect(jsonRes.status()).toBe(200)
      const jsonData = await jsonRes.json()
      expect(jsonData.pages[0].entities).toHaveLength(2)

      const bioRes = await page.request.get(`/api/jobs/${jobId}/entities/export?format=bio`)
      expect(bioRes.status()).toBe(200)
      const bioText = await bioRes.text()
      expect(bioText).toContain('Franz\tB-PER')
      expect(bioText).toContain('parzer\tI-PER')
      expect(bioText).toContain('Wien\tB-LOC')
    })

  test('a new text moves a tag or asks about it, a tag inside another shows, and quick paging keeps the right text',
    async ({ page }) => {
      const jobId = await seedDistinctPagesJob(uniqueName('Entities follow'), 3, 78)
      const [pageId] = await jobPageIds(jobId)
      const linesOf = async (idx: number): Promise<{ id: number }[]> =>
        (await backendFetch(`/api/jobs/${jobId}/transcript/pages/${idx}`, { headers: DEV }))
          .elements.flatMap((el: { lines: { id: number }[] }) => el.lines)
      const send = (path: string, method: string, body: unknown) => backendFetch(path, {
        method, headers: { 'Content-Type': 'application/json', ...DEV }, body: JSON.stringify(body),
      })
      const [first] = await linesOf(0)
      await send(`/api/lines/${first.id}`, 'PATCH', { corrected_text: 'Friedrich von Wien kam.', checked: true })

      await page.goto(`/jobs/${jobId}/entities`)
      const line = page.getByTestId('entity-line').first()
      await expect(line).toHaveText('Friedrich von Wien kam.')
      const select = (from: number, to: number) => line.evaluate((el, [a, b]) => {
        const point = (at: number): [Node, number] => {
          const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
          let left = at
          for (let node = walk.nextNode(); node; node = walk.nextNode()) {
            if (node.parentElement!.closest('[data-entity-badge]')) continue
            if (left <= node.textContent!.length) return [node, left]
            left -= node.textContent!.length
          }
          throw new Error(`no character ${at}`)
        }
        document.getSelection()!.setBaseAndExtent(...point(a), ...point(b))
      }, [from, to])
      const marks = () => line.getByTestId('entity-highlight').evaluateAll((els) => els.map((el) => el.getAttribute('data-class')))
      const stored = async () => (await backendFetch(`/api/jobs/${jobId}/entities?page_id=${pageId}`, { headers: DEV }))
        .entities.map((e: { class_name: string; text: string; needs_review: boolean }) => [e.class_name, e.text, e.needs_review])

      await select(0, 18)
      await page.keyboard.press('1')
      await expect(page.getByTestId('entity-row')).toHaveCount(1)
      await select(13, 18)
      await expect(page.getByTestId('entity-selection-hint')).toContainText('Selected "Wien"')
      await page.keyboard.press('2')
      await expect(page.getByTestId('entity-row')).toHaveCount(2)
      expect(await marks()).toEqual(['persName', 'persName', 'placeName'])
      await expect.poll(stored).toEqual([['persName', 'Friedrich von Wien', false], ['placeName', 'Wien', false]])

      // The line changes elsewhere while this page is open: tagging what it showed is refused.
      await send(`/api/lines/${first.id}`, 'PATCH', { corrected_text: 'Herr Friedrich von Wicn kam.', checked: true })
      await select(19, 22)
      await page.keyboard.press('6')
      await expect(page.getByTestId('entities-error')).toHaveText('the text of this page has changed - select it again')
      await expect(line).toContainText('Herr Friedrich von')
      await expect.poll(stored).toEqual([['persName', 'Friedrich von Wicn', true], ['placeName', 'Wicn', true]])
      const place = page.getByTestId('entity-row').filter({ has: page.getByText('was Wien', { exact: true }) })
      await expect(place).toHaveCount(1)
      await place.getByTestId('entity-confirm').click()
      await expect.poll(stored).toEqual([['persName', 'Friedrich von Wicn', true], ['placeName', 'Wicn', false]])
      await expect(page.getByTestId('entity-confirm')).toHaveCount(1)

      // With its line gone the tag stays listed, and only deleting is left.
      await backendFetch(`/api/lines/${first.id}`, { method: 'DELETE', headers: DEV })
      await page.reload()
      await expect(page.getByTestId('entity-row')).toHaveCount(2)
      await expect(page.getByText('text is gone', { exact: true })).toHaveCount(2)
      await expect(page.getByTestId('entity-confirm')).toHaveCount(0)
      await expect(page.getByTestId('entity-delete')).toHaveCount(2)

      const [second] = await linesOf(1)
      const [third] = await linesOf(2)
      const late: (() => void)[] = []
      await page.route('**/transcript/pages/1', async (route) => {
        await new Promise<void>((go) => { late.push(go) })
        await route.continue()
      })
      await page.getByRole('button', { name: 'Next page' }).click()
      await page.getByRole('button', { name: 'Next page' }).click()
      const lineId = page.getByTestId('entity-line').first()
      await expect(lineId).toHaveAttribute('data-entity-line-id', String(third.id))
      const answered = page.waitForResponse('**/transcript/pages/1')
      late.forEach((go) => go())
      await (await answered).finished()
      await page.evaluate(() => new Promise((r) => { requestAnimationFrame(() => requestAnimationFrame(r)) }))
      await expect(page.getByTestId('entities-page-number')).toHaveValue('3')
      await expect(lineId).toHaveAttribute('data-entity-line-id', String(third.id))
      expect(second.id).not.toBe(third.id)
    })
  test('the address keeps the page, and one tag suggests its class wherever the text stands',
    async ({ page }) => {
      const jobId = await seedDistinctPagesJob(uniqueName('Entities all'), 3, 79)
      const pageIds = await jobPageIds(jobId)
      const texts = ['Reise nach Wien', 'Wiener in Wien, Wien', 'aus Wien']
      for (const [idx, text] of texts.entries()) {
        const [line] = (await backendFetch(`/api/jobs/${jobId}/transcript/pages/${idx}`, { headers: DEV }))
          .elements.flatMap((el: { lines: { id: number }[] }) => el.lines)
        await backendFetch(`/api/lines/${line.id}`, {
          method: 'PATCH', headers: { 'Content-Type': 'application/json', ...DEV },
          body: JSON.stringify({ corrected_text: text, checked: true }),
        })
      }
      const stored = async () => (await backendFetch(`/api/jobs/${jobId}/entities`, { headers: DEV }))
        .entities.map((e: { page_id: number; start_offset: number; source: string; checked: boolean }) =>
          [pageIds.indexOf(e.page_id) + 1, e.start_offset, e.source, e.checked])
      const number = page.getByTestId('entities-page-number')
      const line = page.getByTestId('entity-line').first()

      await page.goto(`/jobs/${jobId}/entities`)
      await number.fill('3')
      await number.press('Enter')
      await expect(line).toHaveText(texts[2])
      await expect(page).toHaveURL(new RegExp(`[?]page=${pageIds[2]}$`))
      await page.reload()
      await expect(line).toHaveText(texts[2])
      await expect(number).toHaveValue('3')
      await number.fill('99')
      await number.press('Enter')
      await expect(number).toHaveValue('3')
      await number.fill('1')
      await number.press('Enter')
      await expect(line).toHaveText(texts[0])

      await line.evaluate((el) => {
        const node = document.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode()!
        document.getSelection()!.setBaseAndExtent(node, 11, node, 15)
      })
      await page.keyboard.press('2')
      await expect.poll(stored).toEqual([[1, 11, 'human', true]])

      const suggested = [[2, 10, 'match', false], [2, 16, 'match', false], [3, 4, 'match', false]]
      await page.getByTestId('entity-tag-all').click()
      const question = page.getByRole('dialog', { name: 'Tag every "Wien"?' })
      await expect(question.getByTestId('confirm-text')).toHaveText(
        'Suggests placeName for 3 more places on 2 pages. Each waits to be confirmed.')
      await question.getByRole('button', { name: 'Cancel' }).click()
      await expect(question).toHaveCount(0)
      expect(await stored()).toEqual([[1, 11, 'human', true]])
      await page.getByTestId('entity-tag-all').click()
      await question.getByRole('button', { name: 'Suggest 3' }).click()
      await expect(page.getByTestId('entities-notice')).toHaveText('Suggested placeName for 3 places on 2 pages.')
      await expect.poll(stored).toEqual([[1, 11, 'human', true], ...suggested])
      await page.getByRole('button', { name: 'Undo' }).click()
      await expect.poll(stored).toEqual([[1, 11, 'human', true]])
      await page.getByRole('button', { name: 'Redo' }).click()
      await expect.poll(stored).toEqual([[1, 11, 'human', true], ...suggested])

      await page.getByTestId('entities-next-open').click()
      await expect(number).toHaveValue('2')
      await expect(page.getByText('Suggested', { exact: true })).toHaveCount(2)
      await page.getByTestId('entities-confirm-all').click()
      await expect.poll(stored).toEqual([
        [1, 11, 'human', true], [2, 10, 'match', true], [2, 16, 'match', true], [3, 4, 'match', false]])
      await expect(page.getByText('Suggested', { exact: true })).toHaveCount(0)
      await page.getByTestId('entities-next-open').click()
      await expect(number).toHaveValue('3')
      await page.getByTestId('entity-dismiss-all').click()
      await page.getByRole('dialog', { name: 'Delete every suggested "Wien"?' })
        .getByRole('button', { name: 'Delete all' }).click()
      await expect.poll(stored).toEqual([[1, 11, 'human', true], [2, 10, 'match', true], [2, 16, 'match', true]])
      await page.getByTestId('entities-next-open').click()
      await expect(page.getByTestId('entities-notice')).toHaveText('No tags left to confirm in this dataset.')
    })
})
