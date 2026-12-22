import type { Locator, Page } from '@playwright/test'
import { test, expect } from '../helpers/test'
import { getPageDetail, jobPageIds, patchJob, seedCompletedJob, uniqueName } from '../helpers/api'
import { clickTile, jobClasses, openTileEditor, seedMapJob, seedRegion, tileIds } from '../helpers/map'
import type { NormPoint } from '../helpers/map'
import { LANDSCAPE, center, clickAt, enterEditMode, openViewer } from '../helpers/viewer'

const IPAD_LANDSCAPE = { width: 1180, height: 820 }

const rail = (page: Page) => page.getByRole('complementary')
const railWidth = async (page: Page) => (await rail(page).boundingBox())!.width
const regionList = (page: Page) => page.getByTestId('region-list')

/** Every pen in the rail, and whether its name is shown in full. */
const penNames = (page: Page) => page.getByTestId('pen-pill').evaluateAll((pills) => pills.map((pill) => {
  const name = pill.querySelector('span')!
  return { name: pill.getAttribute('data-class'), whole: name.scrollWidth <= name.clientWidth }
}))

const scrollsInside = (list: Locator) => list.evaluate((el) => el.scrollHeight > el.clientHeight)

const insideList = (row: Locator) => row.evaluate((el) => {
  const box = el.closest('[data-testid="region-list"]')!.getBoundingClientRect()
  const { top, bottom } = el.getBoundingClientRect()
  return top >= box.top && bottom <= box.bottom
})

async function seedPage(page: Page, name: string, layoutShape?: 'polygon') {
  const jobId = await seedCompletedJob(uniqueName(name), 1, LANDSCAPE)
  if (layoutShape) await patchJob(jobId, { layout_shape: layoutShape })
  const [pageId] = await jobPageIds(jobId)
  await openViewer(page, jobId, pageId)
  await enterEditMode(page)
  return { jobId, pageId }
}

test.describe('Scenario: the editors\' rail under a finger', () => {
  test.use({ hasTouch: true, viewport: IPAD_LANDSCAPE })

  for (const [level, width, shape] of [['boxes', 288, undefined], ['outlines', 336, 'polygon']] as const) {
    test(`the page editor's pens for ${level} show their names in full, and their lists scroll with the rail`,
      async ({ page }) => {
        await seedPage(page, `Touch rail ${level}`, shape)
        const names = await penNames(page)
        expect(names.map((pen) => pen.name)).toEqual(expect.arrayContaining(['Line', 'Paragraph', 'BigParagraph', 'Nested-Column']))
        expect(names.filter((pen) => !pen.whole)).toEqual([])
        expect(await railWidth(page)).toBe(width)

        // Lines, Content and Containers: none is a scroll box of its own, the rail is.
        const lists = page.getByTestId('class-list')
        await expect(lists).toHaveCount(3)
        for (const list of await lists.all()) expect(await scrollsInside(list)).toBe(false)
        expect(await scrollsInside(rail(page))).toBe(true)
      })
  }

  test('selecting a line on the scan scrolls the Regions list to it and leaves the tools where they are',
    async ({ page }) => {
      const { jobId, pageId } = await seedPage(page, 'Touch rail regions')
      const last = (await getPageDetail(jobId, pageId)).elements[1].lines[2]
      const row = page.locator(`[data-testid="region-line-row"][data-line-id="${last.id}"]`)
      expect(await insideList(row)).toBe(false)

      await clickAt(page, center(last.polygon))
      await expect(row).toHaveAttribute('data-selected', 'true')
      await expect.poll(() => insideList(row)).toBe(true)
      expect(await rail(page).evaluate((el) => el.scrollTop)).toBe(0)
      expect((await regionList(page).boundingBox())!.height).toBe(300)
    })

  test('the tile editor names every class, and its Coverage stays in reach under a long list of regions',
    async ({ page }) => {
      const jobId = await seedMapJob(uniqueName('Touch tile rail'))
      const [tileId] = await tileIds(jobId)
      const classId = (await jobClasses(jobId)).find((c) => c.name === 'buildings')!.id
      const corner = (i: number): NormPoint => [0.03 + (i % 6) * 0.15, 0.03 + Math.floor(i / 6) * 0.15]
      const regions = []
      for (let i = 0; i < 30; i++) {
        const [x, y] = corner(i)
        regions.push(await seedRegion(tileId, classId, [[x, y], [x + 0.1, y], [x + 0.1, y + 0.1], [x, y + 0.1]]))
      }
      await openTileEditor(page, jobId, tileId)
      await expect(page.getByTestId('region-row')).toHaveCount(30)

      expect(await penNames(page)).toEqual(['buildings', 'forests', 'rivers', 'roads', 'urban'].map((name) => ({ name, whole: true })))
      expect(await railWidth(page)).toBe(288)
      expect(await scrollsInside(page.getByTestId('class-list'))).toBe(false)

      await page.getByTestId('tool-select').click()
      const [x, y] = corner(29)
      await clickTile(page, [x + 0.05, y + 0.05])
      const row = page.locator(`[data-testid="region-row"][data-region-id="${regions[29].id}"]`)
      await expect(row).toHaveAttribute('data-selected', 'true')
      await expect.poll(() => insideList(row)).toBe(true)
      expect(await rail(page).evaluate((el) => el.scrollTop)).toBe(0)

      expect((await regionList(page).boundingBox())!.height).toBe(300)
      await page.getByText('Uncovered', { exact: true }).scrollIntoViewIfNeeded()
      await expect(page.getByText('Uncovered', { exact: true })).toBeInViewport()
    })

  test('below a tablet\'s width the rail keeps its width, and its lists still scroll with it', async ({ page }) => {
    await seedPage(page, 'Touch rail narrow')
    await page.setViewportSize({ width: 767, height: 820 })
    await expect.poll(() => railWidth(page)).toBe(224)
    for (const list of await page.getByTestId('class-list').all()) expect(await scrollsInside(list)).toBe(false)
  })
})

test('with a mouse the rail stays as narrow as it was, and a long class list scrolls in its own box', async ({ page }) => {
  await page.setViewportSize(IPAD_LANDSCAPE)
  await seedPage(page, 'Mouse rail')
  expect(await railWidth(page)).toBe(224)
  expect(await scrollsInside(page.getByTestId('class-list').nth(1))).toBe(true)
})
