import type { Locator, Page } from '@playwright/test'
import { test, expect } from '../helpers/test'
import {
  backendFetch, createGroup, getPageDetail, jobPageIds, moveJobToGroup, pageLines, seedCompletedJob, seedJobWithoutPipeline,
  shareGroup, uniqueName,
} from '../helpers/api'
import { seedMapJob, tileIds } from '../helpers/map'
import { overlapping, unreachable } from '../helpers/smallScreens'

// Runs in the phone and tablet projects only (playwright.config.ts).
const onPhone = (page: Page) => page.viewportSize()!.width < 768

// The tablet project is the smallest iPad held upright; the largest has room for the sidebar and
// the whole top bar beside controls that are still sized for a finger.
const LARGE_IPAD = [{ width: 1032, height: 1376 }, { width: 1376, height: 1032 }]

async function settle(page: Page, path: string) {
  await page.goto(path)
  await page.waitForLoadState('networkidle')
  // Lazy panels and the queue chip arrive a moment after the network goes quiet.
  await page.waitForTimeout(500)
}

async function expectEveryPageFits(page: Page) {
  const jobId = await seedCompletedJob(uniqueName('Small screens'), 2)
  const workspace = await createGroup(uniqueName('Letters and account books of the monastery at Koenigsfelden'))
  await shareGroup(workspace.id, ['anna', 'ben'])
  await moveJobToGroup(jobId, workspace.id)
  const [pageId] = await jobPageIds(jobId)
  const mapJobId = await seedMapJob(uniqueName('Small screens map'))
  const [tileId] = await tileIds(mapJobId)
  const pages = [
    '/', `/jobs/${jobId}`, `/jobs/${jobId}/transcript`, `/jobs/${jobId}/pages/${pageId}`,
    `/jobs/${jobId}/settings`, `/jobs/${jobId}/entities`, `/jobs/${jobId}/history`, `/jobs/${mapJobId}`, '/models', '/models/evaluations', '/queue', '/new', '/admin',
    '/profile', '/conventions', '/templates', '/augmentations',
  ]
  pages.push(`/jobs/${mapJobId}/tiles/${tileId}`)
  for (const path of pages) {
    await settle(page, path)
    expect.soft(await unreachable(page), path).toEqual([])
    expect.soft(await overlapping(page), path).toEqual([])
  }
  if (!onPhone(page)) {
    await settle(page, `/jobs/${jobId}/pages/${pageId}`)
    await page.getByRole('button', { name: /^Edit/ }).click()
    await expect(page.getByText('Layout complete')).toBeVisible()
    expect.soft(await unreachable(page), 'page editor').toEqual([])
  }
}

test.describe('Scenario: DeepLabel on a phone and a tablet', () => {
  test('the check finds what does not fit, so an empty answer means something', async ({ page }) => {
    await settle(page, '/queue')
    await page.evaluate(() => {
      const wide = document.createElement('p')
      wide.textContent = 'far too wide'
      wide.style.cssText = 'width: 3000px; white-space: nowrap'
      document.querySelector('[data-testid="app-main"]')!.prepend(wide)
    })
    const found = await unreachable(page)
    expect(found).toContainEqual(expect.stringMatching(/^main scrolls sideways by \d+px$/))
    expect(found).toContainEqual(expect.stringMatching(/^p\[app-main\] "far too wide" off screen/))

    await page.evaluate(() => {
      const pair = document.createElement('div')
      pair.innerHTML = '<p>first words</p><p style="margin-top: -20px">second words</p>'
      document.querySelector('[data-testid="app-main"]')!.prepend(pair)
    })
    expect(await overlapping(page)).toContain('"first words" and "second words" overlap')
  })

  test('every page fits the screen: nothing is cut off and no page scrolls sideways', async ({ page }) => {
    await expectEveryPageFits(page)
  })

  for (const size of LARGE_IPAD) {
    test(`every page fits a large iPad at ${size.width} px`, async ({ page }) => {
      test.skip(onPhone(page), 'a tablet size')
      test.setTimeout(120_000)
      await page.setViewportSize(size)
      await expectEveryPageFits(page)
    })
  }

  test('on a tablet of any size a dataset row is whole, its controls clear of one another (#226)', async ({ page }) => {
    test.skip(onPhone(page), 'a phone shows cards')
    const name = uniqueName('Tablet row')
    const jobId = await seedCompletedJob(name)
    const workspace = await createGroup(uniqueName('Tablet workspace'))
    await moveJobToGroup(jobId, workspace.id)
    for (const size of [{ width: 810, height: 1080 }, ...LARGE_IPAD]) {
      await page.setViewportSize(size)
      await settle(page, '/')
      const at = `${size.width} px`
      const list = page.getByTestId('jobs-scroller')
      expect(await list.evaluate((el) => el.scrollWidth - el.clientWidth), `list scrolls sideways at ${at}`).toBe(0)
      const row = page.getByTestId('job-card').filter({ hasText: name })
      const edge = (await list.boundingBox())!
      const pick = (await row.getByRole('checkbox').boundingBox())!
      const title = (await row.getByRole('link', { name }).boundingBox())!
      expect(title.x - (pick.x + pick.width), `checkbox to name at ${at}`).toBeGreaterThanOrEqual(8)
      const buttons = ['Info', 'Download', 'Dataset actions'].map((label) =>
        label === 'Dataset actions' ? row.getByTestId('job-menu') : row.getByRole('button', { name: label }))
      let from = 0
      for (const button of buttons) {
        const box = (await button.boundingBox())!
        expect(box.width, `row button at ${at}`).toBeGreaterThanOrEqual(36)
        expect(box.x, `row button at ${at}`).toBeGreaterThanOrEqual(from)
        from = box.x + box.width
      }
      expect(from, `last row button at ${at}`).toBeLessThanOrEqual(edge.x + edge.width)
      // A cell hides what outgrows its column, so its content is measured against it.
      const cut = await row.locator('td[data-col]').evaluateAll((cells) =>
        cells.filter((c) => c.scrollWidth > c.clientWidth).map((c) => c.getAttribute('data-col')))
      expect(cut, `cells cut off at ${at}`).toEqual([])
      await expect(row.locator('td[data-col="progress"]')).toBeVisible()
      expect((await row.boundingBox())!.height, `room between rows' buttons at ${at}`).toBeGreaterThanOrEqual(42)
      expect((await page.getByLabel('Search datasets').boundingBox())!.width, `search at ${at}`).toBeGreaterThanOrEqual(112)

      const entry = page.getByTestId('dataset-sidebar').getByRole('button', { name: workspace.name })
      const add = page.getByTestId('dataset-sidebar').getByRole('link', { name: `New dataset in ${workspace.name}` })
      const [line, plus] = [(await entry.boundingBox())!, (await add.boundingBox())!]
      expect(Math.abs((line.y + line.height / 2) - (plus.y + plus.height / 2)), `+ beside its workspace at ${at}`).toBeLessThanOrEqual(1)
      expect(Math.min(plus.width, plus.height), `+ at ${at}`).toBeGreaterThanOrEqual(36)
    }
  })

  test('a phone starts with cards and can show rows instead (#254)', async ({ page }) => {
    test.skip(!onPhone(page), 'a tablet shows rows')
    const name = uniqueName('Phone rows')
    await seedCompletedJob(name, 1)
    await settle(page, `/?q=${encodeURIComponent(name)}`)
    const inTable = page.getByRole('row').filter({ has: page.getByRole('link', { name }) })
    await expect(page.getByTestId('job-card')).toHaveCount(1)
    await expect(inTable).toHaveCount(0)
    await page.getByTestId('list-menu').click()
    await page.getByRole('menuitemradio', { name: 'Rows' }).click()
    await expect(inTable).toHaveCount(1)
    await expect(page).toHaveURL(/[?&]view=table/)
    expect(await unreachable(page)).toEqual([])
  })

  test('on a tablet an icon sits in the middle of its larger button (#226)', async ({ page }) => {
    test.skip(onPhone(page), 'a tablet size')
    const jobId = await seedCompletedJob(uniqueName('Tablet icons'))
    const [pageId] = await jobPageIds(jobId)
    await page.setViewportSize(LARGE_IPAD[0])
    const offCentre = (button: Locator) => button.evaluate((el) => {
      const [box, icon] = [el, el.querySelector('svg')!].map((e) => e.getBoundingClientRect())
      return Math.round(Math.abs((box.left + box.width / 2) - (icon.left + icon.width / 2)))
    })
    await settle(page, `/jobs/${jobId}/pages/${pageId}`)
    await expect(page.getByTestId('turn-page')).toHaveCount(2)
    for (const turn of await page.getByTestId('turn-page').all()) expect(await offCentre(turn)).toBeLessThanOrEqual(1)
    expect(await offCentre(page.getByRole('button', { name: 'Re-run OCR on this line' }).first())).toBeLessThanOrEqual(1)
    expect(await offCentre(page.getByTestId('delete-line').first())).toBeLessThanOrEqual(1)
    await settle(page, `/jobs/${jobId}/transcript`)
    expect(await offCentre(page.getByTestId('transcript-immersive'))).toBeLessThanOrEqual(1)
  })

  test('text and the icon beside it stand level in every browser (#226)', async ({ page }) => {
    await settle(page, '/')
    // The strut of a line is its reading font's, whatever faces come first in the stack.
    const drop = await page.evaluate(() => {
      const top = (family: string) => {
        const line = document.createElement('div')
        line.style.cssText = `font: 12px/16px ${family}; height: 16px`
        line.innerHTML = '<span style="display: inline-block; width: 1px"></span>x'
        document.body.append(line)
        const at = line.firstElementChild!.getBoundingClientRect().bottom - line.getBoundingClientRect().top
        line.remove()
        return at
      }
      return [top(getComputedStyle(document.body).fontFamily), top("'IBM Plex Sans'")]
    })
    expect(drop[0]).toBe(drop[1])
  })

  test('the top bar keeps to one line, and on a phone the menu holds the rest', async ({ page }) => {
    await settle(page, '/')
    const bar = page.getByRole('banner')
    const logo = bar.getByRole('link', { name: 'DeepLabel' })
    await expect(logo).toBeVisible()
    await expect(page.getByTestId('queue-pill')).toBeVisible()
    expect((await bar.boundingBox())!.height).toBeLessThanOrEqual(49)
    const links = ['Queue', 'Models', 'Admin', 'New job']
    if (!onPhone(page)) {
      for (const name of links) await expect(bar.getByRole('link', { name, exact: true })).toBeVisible()
      expect(await textLines(bar.getByRole('link', { name: 'New job', exact: true }))).toBe(1)
      expect(await textLines(page.getByTestId('queue-pill'))).toBe(1)
      await expect(page.getByTestId('nav-menu-button')).toBeHidden()
      return
    }
    for (const name of links) await expect(bar.getByRole('link', { name, exact: true })).toBeHidden()
    await page.getByTestId('nav-menu-button').click()
    const menu = page.getByTestId('nav-menu')
    // Queue says what is running as well, after its name.
    for (const name of links) await expect(menu.getByRole('link', { name: new RegExp(`^${name}`) })).toBeVisible()
    await expect(menu.getByTestId('theme-toggle')).toBeVisible()
    await expect(menu.getByTestId('user-menu')).toBeVisible()
    await menu.getByRole('link', { name: 'Models', exact: true }).click()
    await expect(page).toHaveURL(/\/models$/)
    await expect(menu).toBeHidden()
  })

  test('a wide table scrolls inside its card, with the selection and page number kept in view', async ({ page }) => {
    const jobId = await seedCompletedJob(uniqueName('Small screens table'), 2)
    await settle(page, `/jobs/${jobId}`)
    const card = page.getByTestId('pages-table-card')
    const firstRow = card.locator('tbody tr').first()
    await expect(firstRow.locator('td[data-col="idx"]')).toHaveText('1')
    const last = card.locator('thead th').last()
    if (!onPhone(page)) {
      expect(await card.evaluate((c) => c.scrollWidth - c.clientWidth)).toBeLessThanOrEqual(1)
      return
    }
    await firstRow.scrollIntoViewIfNeeded()
    const cardBox = (await card.boundingBox())!
    expect((await last.boundingBox())!.x).toBeGreaterThan(cardBox.x + cardBox.width)
    await card.evaluate((c) => { c.scrollLeft = c.scrollWidth })
    const lastBox = (await last.boundingBox())!
    expect(lastBox.x + lastBox.width).toBeLessThanOrEqual(cardBox.x + cardBox.width + 1)
    const number = (await firstRow.locator('td[data-col="idx"]').boundingBox())!
    expect(number.x).toBeGreaterThanOrEqual(cardBox.x)
    expect(number.x + number.width).toBeLessThan(cardBox.x + cardBox.width / 2)
    await expect(firstRow.getByRole('checkbox')).toBeInViewport()
  })

  test('on a phone the transcript is the text, and a line opens its scan', async ({ page }) => {
    test.skip(!onPhone(page), 'a tablet shows the scan beside the text')
    const jobId = await seedCompletedJob(uniqueName('Small screens transcript'), 2)
    await settle(page, `/jobs/${jobId}/transcript`)
    const text = page.getByTestId('transcript-text')
    await expect(text.getByTestId('transcript-line').first()).toHaveText('Sample Header line 1')
    await expect(page.getByTestId('transcript-scans')).toBeHidden()
    expect((await text.boundingBox())!.width).toBeGreaterThan(page.viewportSize()!.width * 0.8)

    await text.getByTestId('transcript-line').nth(1).tap()
    await expectScanSheet(page, 'Sample Header line 2')
  })

  test('on a phone the page viewer shows the lines, and each opens its scan', async ({ page }) => {
    test.skip(!onPhone(page), 'a tablet shows the scan beside the lines')
    const jobId = await seedCompletedJob(uniqueName('Small screens viewer'), 1)
    const [pageId] = await jobPageIds(jobId)
    await settle(page, `/jobs/${jobId}/pages/${pageId}`)
    const row = page.getByTestId('line-row').nth(1)
    await expect(row).toContainText('Sample Header line 2')
    await expect(page.getByTestId('overlay-box')).toBeHidden()
    await row.getByTestId('line-scan').tap()
    await expectScanSheet(page, 'Sample Header line 2')
  })

  test('on a phone the whole scan opens from above the lines, and a page without lines shows it at once', async ({ page }) => {
    test.skip(!onPhone(page), 'a tablet shows the scan beside the lines')
    const jobId = await seedCompletedJob(uniqueName('Small screens whole page'), 1)
    const [pageId] = await jobPageIds(jobId)
    await settle(page, `/jobs/${jobId}/pages/${pageId}`)
    const scan = page.getByTestId('scan-sheet-page')
    await expect(page.getByTestId('line-row').first()).toBeVisible()
    await expect(scan).toHaveCount(0)
    await page.getByRole('button', { name: 'Whole page' }).tap()
    const sheet = page.getByRole('dialog', { name: 'Page 1' })
    await expectDrawn(page, sheet.getByTestId('scan-sheet-page'))
    await expect(sheet.getByRole('button', { name: 'Line', exact: true })).toHaveCount(0)
    await sheet.getByRole('button', { name: 'Close' }).tap()
    await expect(scan).toHaveCount(0)

    const unread = await seedJobWithoutPipeline(uniqueName('Small screens unread'), 1)
    const [unreadId] = await jobPageIds(unread)
    expect(await pageLines(unread, unreadId)).toEqual([])
    await settle(page, `/jobs/${unread}/pages/${unreadId}`)
    await expect(page.getByText('No lines yet.')).toBeVisible()
    await expect(page.getByTestId('page-at')).toHaveText('Page 1 of 1')
    await expect(page.getByTestId('model-provenance')).toHaveCount(0)
    await expectDrawn(page, scan)
    expect((await scan.boundingBox())!.height).toBeGreaterThan(page.viewportSize()!.height * 0.5)
    await expect(page.getByRole('button', { name: 'Whole page' })).toHaveCount(0)
  })

  test('on a phone the models that read a page are behind one button, and their list fits the screen', async ({ page }) => {
    test.skip(!onPhone(page), 'a tablet shows their numbers')
    const jobId = await seedCompletedJob(uniqueName('Small screens models'), 1)
    const [pageId] = await jobPageIds(jobId)
    const { provenance } = await getPageDetail(jobId, pageId)
    await settle(page, `/jobs/${jobId}/pages/${pageId}`)
    const button = page.getByTestId('model-provenance')
    await expect(button).toHaveText('Models')
    await button.tap()
    const list = page.getByTestId('provenance-popover')
    for (const [stage, id] of [['layout', provenance.layout.id], ['lines', provenance.lines.id], ['ocr', provenance.ocr[0].model.id]]) {
      await expect(list.locator(`[data-stage="${stage}"]`)).toHaveAttribute('data-model-id', String(id))
    }
    const box = (await list.boundingBox())!
    expect(box.x).toBeGreaterThanOrEqual(0)
    expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()!.width)
    expect(await list.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0)
  })

  test('on a phone a workspace heading is one line with its whole name, and one menu for the rest', async ({ page }) => {
    test.skip(!onPhone(page), 'a tablet has room for the buttons')
    const name = uniqueName('Letters')
    const group = await createGroup(name)
    const dataset = uniqueName('Phone list')
    await moveJobToGroup(await seedCompletedJob(dataset, 1), group.id)
    await settle(page, `/?group=${group.id}`)
    const heading = page.getByTestId('section-header')
    await expect(heading).toHaveCount(1)
    const title = heading.getByText(name, { exact: true })
    await expect(title).toBeVisible()
    expect(await title.evaluate((t) => t.scrollWidth - t.clientWidth)).toBe(0)
    const box = (await heading.boundingBox())!
    expect(box.height).toBeLessThanOrEqual(48)
    // The bar and one row of tools, then the list.
    expect(box.y).toBeLessThanOrEqual(120)
    await expect(page.getByTestId('job-card').getByRole('link', { name: dataset })).toBeVisible()

    await heading.getByTestId('workspace-menu').tap()
    const menu = page.getByTestId('workspace-menu-items')
    for (const action of ['Select all', 'Re-run…', 'New folder', 'Members…', 'Settings…', 'Rename', 'Delete']) {
      await expect(menu.getByRole('button', { name: action, exact: true })).toBeVisible()
    }
    await menu.getByRole('button', { name: 'Select all' }).tap()
    await expect(page.getByTestId('bulk-bar')).toContainText('1 selected')
  })

  test('on a phone the list is grouped and sorted from one menu', async ({ page }) => {
    test.skip(!onPhone(page), 'a tablet has a button for each')
    await seedCompletedJob(uniqueName('Phone sort'), 1)
    await settle(page, '/')
    await page.getByTestId('list-menu').tap()
    const menu = page.getByRole('menu', { name: 'List options' })
    await expect(menu.getByRole('menuitemradio', { name: 'Name' })).toBeChecked()
    await menu.getByRole('menuitemradio', { name: 'No grouping' }).tap()
    await expect(page).toHaveURL(/by=none/)
    await expect(menu).toBeHidden()
    await expect(page.getByTestId('list-section')).toHaveCount(1)
  })

  test("on a phone a dataset's first page is on the first screen", async ({ page }) => {
    test.skip(!onPhone(page), 'a tablet has the height')
    const jobId = await seedCompletedJob(uniqueName('Small screens first'), 2)
    await settle(page, `/jobs/${jobId}`)
    const row = (await page.getByTestId('pages-table-card').locator('tbody tr').first().boundingBox())!
    expect(row.y + row.height).toBeLessThanOrEqual(page.viewportSize()!.height)
    const filters = page.getByTestId('page-filters')
    expect((await filters.boundingBox())!.height).toBeLessThanOrEqual(40)
    const back = page.getByTestId('nav-back')
    await expect(back).toHaveText('Datasets')
    await back.tap()
    await expect(page).toHaveURL(/\/$/)
  })

  test('on a phone the page viewer turns its pages from the footer', async ({ page }) => {
    test.skip(!onPhone(page), 'a phone has no arrow keys')
    const jobId = await seedCompletedJob(uniqueName('Small screens pages'), 2)
    const [first, second] = await jobPageIds(jobId)
    await settle(page, `/jobs/${jobId}/pages/${first}`)
    await expect(page.getByTestId('page-at')).toHaveText('Page 1 of 2')
    await expect(page.getByRole('button', { name: 'Previous page' })).toBeDisabled()
    await page.getByRole('button', { name: 'Next page' }).tap()
    await expect(page).toHaveURL(new RegExp(`/pages/${second}$`))
    await expect(page.getByTestId('page-at')).toHaveText('Page 2 of 2')
    await expect(page.getByRole('button', { name: 'Next page' })).toBeDisabled()
  })

  test('on a phone the characters are one row, shown only while a line is edited', async ({ page }) => {
    test.skip(!onPhone(page), 'a tablet has the whole keyboard')
    const jobId = await seedCompletedJob(uniqueName('Small screens keys'), 1)
    const [pageId] = await jobPageIds(jobId)
    // Set to always show, which on a larger screen it then does.
    await page.route('**/api/settings', async (route) => {
      if (route.request().method() !== 'GET') return route.continue()
      const response = await route.fetch()
      await route.fulfill({ response, json: { ...await response.json(), keyboard_mode: 'show' } })
    })
    await settle(page, `/jobs/${jobId}/pages/${pageId}`)
    const keys = page.getByTestId('phone-keys')
    await expect(page.getByTestId('line-row').first()).toBeVisible()
    await expect(keys).toHaveCount(0)

    await page.getByTestId('line-text').first().tap()
    const editor = page.getByTestId('line-editor')
    await expect(keys).toBeVisible()
    await expect(page.getByTestId('virtual-keyboard')).toHaveCount(0)
    const strip = (await keys.boundingBox())!
    const line = (await editor.boundingBox())!
    expect(strip.height).toBeLessThanOrEqual(48)
    expect(line.y + line.height).toBeLessThanOrEqual(strip.y)

    await editor.press('End')
    await keys.getByRole('button', { name: 'ß', exact: true }).tap()
    await expect(editor).toHaveValue('Sample Header line 1ß')
    await editor.press('Enter')
    await expect(keys).toHaveCount(0)
    await expect.poll(async () => (await pageLines(jobId, pageId))[0].corrected_text).toBe('Sample Header line 1ß')
  })

  test('on a phone the picture of the line stays above the keyboard while it is typed', async ({ page }) => {
    test.skip(!onPhone(page), 'a tablet shows the scan beside the lines')
    const jobId = await seedCompletedJob(uniqueName('Small screens picture'), 1)
    const [pageId] = await jobPageIds(jobId)
    const lines = await pageLines(jobId, pageId)
    // About what a phone's own keyboard leaves of the screen.
    await page.setViewportSize({ width: 390, height: 440 })
    await settle(page, `/jobs/${jobId}/pages/${pageId}`)
    const picture = page.getByTestId('phone-line-picture')
    const texts = page.getByTestId('line-text')
    const editor = page.getByTestId('line-editor')
    await expect(texts.first()).toBeVisible()
    await expect(picture).toHaveCount(0)

    const last = lines.length - 1
    await texts.nth(last).tap()
    await expect(picture.getByRole('img')).toHaveAttribute('src', new RegExp(`^/api/lines/${lines[last].id}/crop`))
    await expect.poll(() => picture.getByRole('img').evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0)
    const strip = (await picture.boundingBox())!
    const typed = (await editor.boundingBox())!
    expect((await picture.getByRole('img').boundingBox())!.height).toBe(56)
    expect(strip.width).toBe(390)
    expect(typed.y + typed.height).toBeLessThanOrEqual(strip.y)
    // Its text wraps over two rows here, and neither is cut off by the end of the list.
    expect(typed.height).toBeGreaterThan(40)
    expect(await editor.evaluate((el) => {
      let list = el.parentElement!
      while (getComputedStyle(list).overflowY !== 'auto') list = list.parentElement!
      return list.getBoundingClientRect().bottom - el.getBoundingClientRect().bottom
    })).toBeGreaterThanOrEqual(0)
    expect(strip.y + strip.height).toBeLessThanOrEqual((await page.getByTestId('phone-keys').boundingBox())!.y)

    // Touching the picture, to move along a long line, leaves the line open.
    await picture.tap()
    await expect(editor).toBeFocused()
    await editor.fill('Vom Bild abgeschrieben')
    // The next line is where it was, so a tap on it opens it, and saves this one.
    await texts.first().tap()
    await expect(editor).toHaveValue('Sample Header line 1')
    await expect(picture.getByRole('img')).toHaveAttribute('src', new RegExp(`^/api/lines/${lines[0].id}/crop`))
    await expect.poll(async () => (await pageLines(jobId, pageId))[last].corrected_text).toBe('Vom Bild abgeschrieben')

    await editor.press('Enter')
    await expect(picture).toHaveCount(0)
  })

  test("on a phone the picture and characters stand on Safari's keyboard, also once it has moved the page up", async ({ page }) => {
    test.skip(!onPhone(page), 'a tablet shows the scan beside the lines')
    const jobId = await seedCompletedJob(uniqueName('Small screens Safari'), 1)
    const [pageId] = await jobPageIds(jobId)
    await page.setViewportSize({ width: 393, height: 729 })
    // As an iPhone reports itself with its keyboard open: the page keeps its height, the visible
    // part of it is shorter and further down, and innerHeight has shrunk along with that part.
    await page.addInitScript(() => {
      const seen = Object.assign(new EventTarget(), { height: 729, offsetTop: 0 })
      Object.defineProperty(window, 'visualViewport', { value: seen })
      Object.defineProperty(window, 'innerHeight', { get: () => seen.height })
      Object.assign(window, { openKeyboard: (height: number, offsetTop: number) => {
        Object.assign(seen, { height, offsetTop })
        seen.dispatchEvent(new Event('resize'))
      } })
    })
    const keyboard = (height: number, offsetTop: number) => page.evaluate(([h, top]) =>
      (window as unknown as { openKeyboard: (h: number, top: number) => void }).openKeyboard(h, top), [height, offsetTop])
    await settle(page, `/jobs/${jobId}/pages/${pageId}`)
    const keys = page.getByTestId('phone-keys')
    const foot = async () => { const box = (await keys.boundingBox())!; return Math.round(box.y + box.height) }
    const editorClear = async () => {
      const editor = (await page.getByTestId('line-editor').boundingBox())!
      return (await page.getByTestId('phone-line-picture').boundingBox())!.y - (editor.y + editor.height)
    }

    await page.getByTestId('line-text').last().tap()
    await expect.poll(foot).toBe(729)
    await keyboard(429, 172)
    await expect.poll(foot).toBe(601)
    await expect.poll(editorClear).toBeGreaterThanOrEqual(0)
    await keyboard(429, 0)
    await expect.poll(foot).toBe(429)
    await expect.poll(editorClear).toBeGreaterThanOrEqual(0)

    // A finger moves along the characters, on a slant too, and types none of them.
    const strip = (await keys.boundingBox())!
    const touch = await page.context().newCDPSession(page)
    const finger = (type: string, x: number, y: number) => touch.send('Input.dispatchTouchEvent', {
      type: type as 'touchMove', touchPoints: type === 'touchEnd' ? [] : [{ x, y }],
    })
    await finger('touchStart', 330, strip.y + 35)
    for (let step = 1; step <= 12; step++) await finger('touchMove', 330 - step * 20, strip.y + 35 - step * 2)
    await finger('touchEnd', 0, 0)
    await expect.poll(() => keys.evaluate((el) => el.scrollLeft)).toBeGreaterThan(150)
    await expect(page.getByTestId('line-editor')).toHaveValue('Sample Paragraph line 3')
  })

  test('on a phone the characters last used lead the row from the next line on', async ({ page }) => {
    test.skip(!onPhone(page), 'a tablet has the whole keyboard')
    const jobId = await seedCompletedJob(uniqueName('Small screens recent keys'), 1)
    const [pageId] = await jobPageIds(jobId)
    await settle(page, `/jobs/${jobId}/pages/${pageId}`)
    const texts = page.getByTestId('line-text')
    const editor = page.getByTestId('line-editor')
    const keys = page.getByTestId('phone-keys').getByRole('button')
    await texts.first().tap()
    await expect(keys.first()).toBeVisible()
    const usual = await keys.allTextContents()
    const [late, last] = [usual[usual.length - 5], usual[usual.length - 1]]

    await editor.press('End')
    await keys.nth(usual.length - 5).tap()
    await keys.nth(usual.length - 1).tap()
    await expect(editor).toHaveValue(`Sample Header line 1${late}${last}`)
    // Nothing moves while the line is open.
    expect(await keys.allTextContents()).toEqual(usual)

    // The first line's text gave way to its editor, so this is the second line.
    await texts.first().tap()
    await expect(editor).toHaveValue('Sample Header line 2')
    const reordered = [last, late, ...usual.filter((key) => key !== last && key !== late)]
    await expect.poll(() => keys.allTextContents()).toEqual(reordered)
    await expect(keys.first()).toBeInViewport({ ratio: 1 })
    await expect.poll(async () => (await pageLines(jobId, pageId))[0].corrected_text).toBe(`Sample Header line 1${late}${last}`)

    await settle(page, `/jobs/${jobId}/pages/${pageId}`)
    await texts.first().tap()
    await expect.poll(() => keys.allTextContents()).toEqual(reordered)
  })

  test('on a phone a line of the page viewer is one row: its check, its text and its scan', async ({ page }) => {
    test.skip(!onPhone(page), 'a tablet shows the whole rail')
    const jobId = await seedCompletedJob(uniqueName('Small screens rows'), 1)
    const [pageId] = await jobPageIds(jobId)
    await settle(page, `/jobs/${jobId}/pages/${pageId}`)
    const row = page.getByTestId('line-row').first()
    expect((await row.boundingBox())!.height).toBeLessThanOrEqual(40)
    await expect(row.getByTestId('line-scan')).toBeVisible()
    await expect(row.getByTestId('delete-line')).toHaveCount(0)
    expect((await page.getByTestId('viewer-header').boundingBox())!.height).toBeLessThanOrEqual(48)
    await row.getByRole('checkbox').tap()
    await expect.poll(async () => (await pageLines(jobId, pageId))[0].checked).toBeTruthy()
  })

  test('on a phone a tile is looked at and marked reviewed, without the drawing tools', async ({ page }) => {
    test.skip(!onPhone(page), 'a tablet draws')
    const jobId = await seedMapJob(uniqueName('Small screens tile'))
    const [tileId] = await tileIds(jobId)
    await settle(page, `/jobs/${jobId}/tiles/${tileId}`)
    await expect(page.getByRole('complementary')).toHaveCount(0)
    await page.getByTestId('tile-reviewed').tap()
    await expect.poll(async () => (await getPageDetail(jobId, tileId)).layout_checked).toBeTruthy()
  })

  test('a phone has no editor, and a window narrowed to one while editing says so', async ({ page }) => {
    test.skip(!onPhone(page), 'a tablet edits')
    const jobId = await seedCompletedJob(uniqueName('Small screens edit'), 1)
    const [pageId] = await jobPageIds(jobId)
    const { width, height } = page.viewportSize()!
    const edit = page.getByRole('button', { name: /^Edit/ })
    await settle(page, `/jobs/${jobId}/pages/${pageId}`)
    await expect(page.getByTestId('line-row').first()).toBeVisible()
    await expect(edit).toHaveCount(0)
    await page.setViewportSize({ width: 844, height: 600 })
    await edit.tap()
    await expect(page.getByTestId('overlay-box')).toBeVisible()
    await page.setViewportSize({ width, height })
    const note = page.getByTestId('phone-edit-note')
    await expect(note).toContainText('Open this page on a tablet or a computer to draw')
    await expect(page.getByTestId('overlay-box')).toHaveCount(0)
    expect(await unreachable(page)).toEqual([])
    await note.getByRole('button', { name: 'Back to the text' }).tap()
    await expect(page.getByTestId('line-row').first()).toBeVisible()
  })

  test('on a tablet, tapping a transcript line outlines it on the scan, as hovering does', async ({ page }) => {
    test.skip(onPhone(page), 'a phone shows the text only')
    const jobId = await seedCompletedJob(uniqueName('Small screens tap'), 1)
    await settle(page, `/jobs/${jobId}/transcript`)
    const outline = page.getByTestId('transcript-highlight').locator('polygon')
    await expect(page.getByTestId('transcript-scan').first()).toBeVisible()
    await expect(outline).toHaveCount(0)
    // The emulated tablet has a mouse as well, whose resting place can undo the first tap.
    await expect(async () => {
      await page.getByTestId('transcript-line').nth(1).tap()
      await expect(outline).toHaveCount(1, { timeout: 1000 })
    }).toPass()
  })

  test('selected text is tagged by tapping a class, and the tag spread and confirmed by taps', async ({ page }) => {
    const jobId = await seedCompletedJob(uniqueName('Tagging by touch'), 2)
    const [first, second] = await jobPageIds(jobId)
    const stored = async () => (await backendFetch(`/api/jobs/${jobId}/entities`)).entities
      .map((e: { page_id: number; text: string; source: string; checked: boolean }) => [e.page_id, e.text, e.source, e.checked])
    for (const pageId of [first, second]) {
      const [line] = await pageLines(jobId, pageId)
      await backendFetch(`/api/lines/${line.id}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ corrected_text: 'Reise nach Wien', checked: true }),
      })
    }
    // Safari on an iPhone can answer the browser's own question with no, unseen.
    await page.addInitScript(() => { window.confirm = () => false })
    await settle(page, `/jobs/${jobId}/entities`)
    await page.getByTestId('entity-line').filter({ hasText: 'Reise nach Wien' }).evaluate((el) => {
      const text = document.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode()!
      document.getSelection()!.setBaseAndExtent(text, 11, text, 15)
    })
    await expect(page.getByTestId('entity-selection-hint')).toContainText('Selected "Wien"')
    await page.locator('[data-testid="entity-class-btn"][data-class="placeName"]').tap()
    await expect.poll(stored).toEqual([[first, 'Wien', 'human', true]])
    await expect(page.getByTestId('entity-selection-hint')).toHaveText('Select text below, then tap a class.')
    await page.getByTestId('entity-tag-all').tap()
    await page.getByRole('dialog').getByRole('button', { name: 'Suggest 1' }).tap()
    await expect.poll(stored).toEqual([[first, 'Wien', 'human', true], [second, 'Wien', 'match', false]])
    await page.getByRole('button', { name: 'Next unconfirmed' }).tap()
    await expect(page.getByTestId('entities-page-number')).toHaveValue('2')
    await expect(page.getByTestId('entity-confirm')).toBeInViewport()
    await page.getByTestId('entity-confirm').tap()
    await expect.poll(stored).toEqual([[first, 'Wien', 'human', true], [second, 'Wien', 'match', true]])
  })

  test('on a touch screen every control is a target 36 px across', async ({ page }) => {
    const jobId = await seedCompletedJob(uniqueName('Small screens touch'), 1)
    const [pageId] = await jobPageIds(jobId)
    for (const path of [`/jobs/${jobId}`, `/jobs/${jobId}/transcript`, `/jobs/${jobId}/pages/${pageId}`]) {
      await settle(page, path)
      const controls = page.locator('button, input[type="checkbox"], select, [role="button"], [role="switch"], '
        + '[role="slider"], [role="separator"], [role="tab"]')
      await expect(controls.first()).toBeVisible()
      expect.soft(await missedTaps(page, 36), path).toEqual([])
    }
  })
})

/** Controls a finger can miss: a tap just inside `across` px from edge to edge, in any
 *  direction along the axes from the centre of each, must reach it - the control itself,
 *  something inside it, or a label that hands the tap to it. */
function missedTaps(page: Page, across: number): Promise<string[]> {
  return page.evaluate((far) => {
    const selector = 'button, input[type="checkbox"], select, [role="button"], [role="switch"], '
      + '[role="slider"], [role="separator"], [role="tab"]'
    const missed: string[] = []
    for (const control of document.querySelectorAll<HTMLElement>(selector)) {
      if (control.closest('[aria-hidden="true"], [inert], :disabled')) continue
      const { width, height } = control.getBoundingClientRect()
      if (width === 0 || height === 0) continue
      control.scrollIntoView({ block: 'center', inline: 'center' })
      const r = control.getBoundingClientRect()
      const [cx, cy] = [r.left + r.width / 2, r.top + r.height / 2]
      const W = document.documentElement.clientWidth
      const H = document.documentElement.clientHeight
      const reaches = (x: number, y: number) => {
        const hit = document.elementFromPoint(Math.min(W - 1, Math.max(0, x)), Math.min(H - 1, Math.max(0, y)))
        return !!hit && (control.contains(hit) || hit.closest('label')?.control === control)
      }
      // Along the axes rather than at the corners, which a rounded control rightly misses.
      const reach = [[-far, 0], [far, 0], [0, -far], [0, far]]
      if (!reach.every(([dx, dy]) => reaches(cx + dx, cy + dy))) {
        const name = (control.getAttribute('aria-label') ?? control.innerText ?? '').trim().replace(/\s+/g, ' ')
        missed.push(`${control.closest('[data-testid]')?.getAttribute('data-testid') ?? control.tagName.toLowerCase()} "${name.slice(0, 24)}"`)
      }
    }
    return [...new Set(missed)]
  }, across / 2 - 1)
}

/** How many lines the text inside an element is set on. */
function textLines(element: Locator): Promise<number> {
  return element.evaluate((el) => {
    const tops: number[] = []
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (!n.textContent?.trim()) continue
      const range = document.createRange()
      range.selectNodeContents(n)
      for (const r of range.getClientRects()) if (!tops.some((t) => Math.abs(t - r.top) < 4)) tops.push(r.top)
    }
    return tops.length
  })
}

/** The scan is on the canvas: a surface that never got its tiles is one blank colour. */
async function expectDrawn(page: Page, scan: Locator) {
  await expect(scan).toBeVisible()
  expect((await scan.boundingBox())!.width).toBeGreaterThan(page.viewportSize()!.width * 0.8)
  await expect.poll(() => scan.locator('canvas').first().evaluate((el) => {
    const canvas = el as HTMLCanvasElement
    const { data } = canvas.getContext('2d')!.getImageData(canvas.width / 2, canvas.height / 2, 1, 1)
    return data[3]
  })).toBe(255)
}

async function expectScanSheet(page: Page, line: string) {
  const sheet = page.getByRole('dialog', { name: line })
  await expect(sheet).toBeVisible()
  const crop = sheet.getByTestId('scan-sheet-crop')
  await expect(crop).toBeVisible()
  expect((await crop.boundingBox())!.width).toBeGreaterThan(page.viewportSize()!.width * 0.8)
  await expect(sheet.getByTestId('scan-sheet-line')).toHaveCount(0)
  await sheet.getByRole('button', { name: 'Whole page' }).tap()
  await expect(sheet.getByTestId('scan-sheet-line')).toHaveCount(1)
  await sheet.getByRole('button', { name: 'Close' }).tap()
  await expect(sheet).toBeHidden()
}
