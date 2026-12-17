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
})
