import { test, expect } from '../helpers/test'
import {
  correctLine, jobPageIds, pageLines, resetPalette, seedCompletedJob, setKeyboardSource,
  setLineFill, setPageOverlays, uniqueName,
} from '../helpers/api'
import { LANDSCAPE, openViewer } from '../helpers/viewer'

test.describe('Scenario: customizing hotkeys', () => {
  test('a remapped key works in the page viewer', async ({ page }) => {
    const jobId = await seedCompletedJob(uniqueName('Hotkeys'), 1, LANDSCAPE)
    const [pageId] = await jobPageIds(jobId)

    await page.goto('/settings?section=keys')
    const row = page.locator('[data-testid="hotkey-row"][data-command="lineDown"]')
    await row.getByTestId('hotkey-bind').click()
    await expect(row.getByTestId('hotkey-bind')).toHaveText('press a key…')
    await page.keyboard.press('n')
    await expect(row.getByTestId('hotkey-bind')).toHaveText('N')

    await openViewer(page, jobId, pageId)
    await page.mouse.move(2, 2)
    await page.keyboard.press('n')
    await expect(
      page.getByTestId('line-row').filter({ hasText: 'Sample Header line 1' }),
    ).toHaveAttribute('data-hot', 'true')
  })

  test('the virtual keyboard can be pinned, hidden, or shown only while editing', async ({ page }) => {
    const jobId = await seedCompletedJob(uniqueName('Vkbd'), 1, LANDSCAPE)
    const [pageId] = await jobPageIds(jobId)
    await openViewer(page, jobId, pageId)

    const keys = page.getByRole('button', { name: /^Keys/ })
    const glyph = page.getByTitle('Insert ä', { exact: true })

    await expect(glyph).toHaveCount(0) // auto: hidden while not editing
    await keys.click() // show: always visible
    await expect(glyph).toBeVisible()
    await keys.click() // hide: never, not even while editing
    await expect(glyph).toHaveCount(0)
    await page.getByTestId('line-text').first().click()
    await expect(glyph).toHaveCount(0)
    await keys.click() // back to auto, with an active edit -> visible
    await page.getByTestId('line-text').first().click()
    await expect(glyph).toBeVisible()
  })

  test('the keyboard is resized by its corner, and stays that size', async ({ page }) => {
    const jobId = await seedCompletedJob(uniqueName('Vkbd size'), 1, LANDSCAPE)
    const [pageId] = await jobPageIds(jobId)
    await openViewer(page, jobId, pageId)
    // Start an edit rather than pinning the keyboard: the mode is one setting shared by
    // every spec, and leaving it changed takes the keyboard away from all of them.
    await page.getByTestId('line-text').first().click()

    const glyph = page.getByTitle('Insert ä', { exact: true })
    await expect(glyph).toBeVisible()
    const grip = page.getByTestId('keyboard-grip')
    const board = page.locator('div').filter({ has: grip }).last()
    const before = { key: (await glyph.boundingBox())!, board: (await board.boundingBox())! }

    // Up and to the left: wider, with bigger keys. The grip sits at the top-left corner,
    // and the board is centred, so moving out widens it from both sides.
    const at = (await grip.boundingBox())!
    await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2)
    await page.mouse.down()
    await page.mouse.move(at.x - 120, at.y - 40, { steps: 10 })
    await page.mouse.up()

    await expect.poll(async () => (await glyph.boundingBox())!.height)
      .toBeGreaterThan(before.key.height)
    expect((await board.boundingBox())!.width).toBeGreaterThan(before.board.width)

    // Smaller keys are the lever that shortens it: the same board, less of it.
    const wide = (await board.boundingBox())!
    const now = (await grip.boundingBox())!
    await page.mouse.move(now.x + now.width / 2, now.y + now.height / 2)
    await page.mouse.down()
    await page.mouse.move(now.x, now.y + 60, { steps: 10 })
    await page.mouse.up()
    await expect.poll(async () => (await board.boundingBox())!.height)
      .toBeLessThan(wide.height)

    // It is remembered, so the shape is settled once rather than every page.
    const settled = (await glyph.boundingBox())!.height
    await openViewer(page, jobId, pageId)
    await page.getByTestId('line-text').first().click()
    await expect.poll(async () =>
      (await page.getByTitle('Insert ä', { exact: true }).boundingBox())!.height)
      .toBeCloseTo(settled, 0)

    // A double-click on the corner puts the default size back: 28 px keys.
    expect(settled).not.toBeCloseTo(28, 0)
    await page.getByTestId('keyboard-grip').dblclick()
    await expect.poll(async () =>
      (await page.getByTitle('Insert ä', { exact: true }).boundingBox())!.height)
      .toBeCloseTo(28, 0)
  })

  test('a click on the keyboard between its keys leaves the edit open and the line unchecked', async ({ page }) => {
    const jobId = await seedCompletedJob(uniqueName('Vkbd miss'), 1, LANDSCAPE)
    const [pageId] = await jobPageIds(jobId)
    await openViewer(page, jobId, pageId)
    const [first] = await pageLines(jobId, pageId)
    await page.getByTestId('line-text').first().click()
    const editor = page.getByTestId('line-editor')
    await editor.press('End')
    await editor.pressSequentially('x')

    // The board's own padding, past the last key: no character, so nothing to insert.
    const board = (await page.getByTestId('virtual-keyboard').boundingBox())!
    await page.mouse.click(board.x + board.width - 2, board.y + board.height - 2)

    await expect(editor).toBeFocused()
    await expect(editor).toHaveValue(`${first.text}x`)
    const stored = (await pageLines(jobId, pageId)).find((l) => l.id === first.id)!
    expect(stored.corrected_text).toBeNull()
    expect(stored.checked).toBe(false)
  })

  test('the keyboard sits above the footer, moves where it is dragged, and docks again', async ({ page }) => {
    const jobId = await seedCompletedJob(uniqueName('Vkbd place'), 1, LANDSCAPE)
    const [pageId] = await jobPageIds(jobId)
    await openViewer(page, jobId, pageId)
    await page.getByTestId('line-text').first().click()

    const board = page.getByTestId('virtual-keyboard')
    const footer = page.getByRole('contentinfo')
    await expect(board).toBeVisible()
    await expect(footer).toHaveCount(1)
    const docked = async () => {
      const [b, f] = [(await board.boundingBox())!, (await footer.boundingBox())!]
      return b.y + b.height <= f.y
    }
    await expect.poll(docked).toBe(true)

    const handle = page.getByTestId('keyboard-move')
    const from = (await board.boundingBox())!
    const at = (await handle.boundingBox())!
    await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2)
    await page.mouse.down()
    // The board spans most of the canvas, so there is little room to the side.
    await page.mouse.move(at.x + at.width / 2 - 40, at.y + at.height / 2 - 200, { steps: 10 })
    await page.mouse.up()
    await expect.poll(async () => Math.round((await board.boundingBox())!.y)).toBe(Math.round(from.y - 200))
    expect(Math.round((await board.boundingBox())!.x)).toBe(Math.round(from.x - 40))

    // Remembered across pages, like its size.
    await openViewer(page, jobId, pageId)
    await page.getByTestId('line-text').first().click()
    await expect.poll(async () => Math.round((await board.boundingBox())!.y)).toBe(Math.round(from.y - 200))

    // Floating, it offers its way back: Dock puts it above the footer again.
    const dock = page.getByTestId('keyboard-dock')
    await dock.click()
    await expect.poll(async () => Math.round((await board.boundingBox())!.y)).toBe(Math.round(from.y))
    expect(Math.round((await board.boundingBox())!.x)).toBe(Math.round(from.x))
    expect(await docked()).toBe(true)
    await expect(dock).toHaveCount(0)

    // Dragged back down to the bottom edge, it shows where it will land and docks there.
    const lift = (await handle.boundingBox())!
    await page.mouse.move(lift.x + lift.width / 2, lift.y + lift.height / 2)
    await page.mouse.down()
    await page.mouse.move(lift.x + lift.width / 2 + 30, lift.y - 150, { steps: 10 })
    await page.mouse.up()
    await expect(dock).toBeVisible()
    const up = (await handle.boundingBox())!
    await page.mouse.move(up.x + up.width / 2, up.y + up.height / 2)
    await page.mouse.down()
    await page.mouse.move(up.x + up.width / 2, up.y + 2000, { steps: 10 })
    await expect(page.getByTestId('keyboard-dock-target')).toBeVisible()
    await page.mouse.up()
    await expect(page.getByTestId('keyboard-dock-target')).toHaveCount(0)
    await expect.poll(async () => Math.round((await board.boundingBox())!.y)).toBe(Math.round(from.y))
    expect(Math.round((await board.boundingBox())!.x)).toBe(Math.round(from.x))
    await expect(dock).toHaveCount(0)
  })

  test('a character typed into Settings joins the palette and reaches the line editor', async ({ page }) => {
    const jobId = await seedCompletedJob(uniqueName('Glyphs'), 1, LANDSCAPE)
    const [pageId] = await jobPageIds(jobId)
    const palette = async () => (await (await page.request.get('/api/settings')).json()).keyboard

    await page.goto('/settings?section=characters')
    await page.getByTestId('palette-reset').click()
    await expect.poll(palette).toContain('ä') // the save landed; now the palette is known
    const base = await palette()

    // Ꙭ is in no group below: the model reads bytes, so the grid is a starting point
    // rather than the set of characters a palette may hold.
    await page.getByTestId('custom-glyphs').fill('Ꙭ')
    await page.getByRole('button', { name: 'Add', exact: true }).click()
    await expect.poll(palette).toEqual([...base, 'Ꙭ'])
    const ownGroup = page.getByTestId('own-glyphs').getByRole('button', { name: 'Your own', exact: true })
    const own = page.getByTestId('own-glyphs').getByRole('button', { name: 'Ꙭ' })
    await ownGroup.click()
    await expect(own).toBeVisible()

    await openViewer(page, jobId, pageId)
    await page.getByTestId('line-text').first().click()
    await expect(page.getByTitle('Insert Ꙭ', { exact: true })).toBeVisible()

    // and the row it lands in is how it comes back off again
    await page.goto('/settings?section=characters')
    await ownGroup.click()
    await own.click()
    await expect.poll(palette).toEqual(base)
    await expect(page.getByTestId('own-glyphs')).toHaveCount(0)
  })

  test('an empty palette still says where the keyboard is set up', async ({ page }) => {
    const jobId = await seedCompletedJob(uniqueName('No glyphs'), 1, LANDSCAPE)
    const [pageId] = await jobPageIds(jobId)
    const palette = async () => (await (await page.request.get('/api/settings')).json()).keyboard

    await page.goto('/settings?section=characters')
    await page.getByTestId('palette-clear').click()
    await expect.poll(palette).toEqual([])

    // With no keys there is nothing to show - but taking the control away too is what
    // left the keyboard with no way back from the page that wants it.
    await openViewer(page, jobId, pageId)
    const keys = page.getByRole('button', { name: /^Keys/ })
    await expect(keys).toHaveAccessibleName('Keys none')
    await expect(page.getByTitle('Insert ä', { exact: true })).toHaveCount(0)

    // And it leads to the one place that can fill it.
    await keys.click()
    await expect(page).toHaveURL(/\/people\/dev\?section=characters/)
    await page.getByTestId('palette-reset').click()
    await expect.poll(palette).toContain('ä')

    // Paired: with keys again the same control goes back to cycling the keyboard, and
    // the bar it cycles is there to be shown.
    await openViewer(page, jobId, pageId)
    await expect(page.getByRole('button', { name: /^Keys/ })).toHaveAccessibleName('Keys auto')
    await page.getByTestId('line-text').first().click()
    await expect(page.getByTitle('Insert ä', { exact: true })).toBeVisible()
  })
})

test.describe('Scenario: arranging the character keyboard', () => {
  const palette = async (page: import('@playwright/test').Page): Promise<string[]> =>
    (await (await page.request.get('/api/settings')).json()).keyboard

  // These tests rearrange the palette, so "it contains ä" would already be true before
  // the reset landed. The defaults' own opening is what proves it did.
  async function resetPalette(page: import('@playwright/test').Page) {
    await page.getByTestId('palette-reset').click()
    await expect.poll(async () => (await palette(page)).slice(0, 3)).toEqual(['ä', 'ö', 'ü'])
  }

  test('a key is moved along the bar, and the bar under the editor follows', async ({ page }) => {
    const jobId = await seedCompletedJob(uniqueName('Order'), 1, LANDSCAPE)
    const [pageId] = await jobPageIds(jobId)

    await page.goto('/settings?section=characters')
    await resetPalette(page)
    const start = await palette(page)

    // Focus the first key and walk it two places to the right.
    const first = page.getByTestId('palette-key').first()
    await first.focus()
    await page.keyboard.press('ArrowRight')
    await expect.poll(() => palette(page)).toEqual(['ö', 'ä', ...start.slice(2)])
    // Focus survives the move, so the next press keeps moving the same character.
    await page.keyboard.press('ArrowRight')
    await expect.poll(() => palette(page)).toEqual(['ö', 'ü', 'ä', ...start.slice(3)])

    // The strip shows the stored order, and so does the bar under the line editor.
    await expect(page.getByTestId('palette-key').first()).toHaveAttribute('data-char', 'ö')
    await openViewer(page, jobId, pageId)
    await page.getByTestId('line-text').first().click()
    const keys = page.locator('[title^="Insert "]')
    await expect(keys.nth(0)).toHaveAttribute('title', 'Insert ö')
    await expect(keys.nth(1)).toHaveAttribute('title', 'Insert ü')
    await expect(keys.nth(2)).toHaveAttribute('title', 'Insert ä')
  })

  test('a key is dragged to a new place', async ({ page }) => {
    await page.goto('/settings?section=characters')
    await resetPalette(page)
    const start = await palette(page)

    const keys = page.getByTestId('palette-key')
    await keys.first().dragTo(keys.nth(2))
    await expect.poll(() => palette(page)).toEqual([start[1], start[2], start[0], ...start.slice(3)])
  })

  test('Backspace takes a key off the bar', async ({ page }) => {
    await page.goto('/settings?section=characters')
    await resetPalette(page)
    const start = await palette(page)

    await page.getByTestId('palette-key').first().focus()
    await page.keyboard.press('Backspace')
    await expect.poll(() => palette(page)).toEqual(start.slice(1))
    await expect(page.getByTestId('palette-key')).toHaveCount(start.length - 1)
  })
})

test.describe('Scenario: finding the characters to add', () => {
  const settings = async (page: import('@playwright/test').Page) =>
    (await page.request.get('/api/settings')).json()
  const glyphs = (page: import('@playwright/test').Page) =>
    page.getByTestId('glyph').evaluateAll((keys) => keys.map((k) => (k as HTMLElement).dataset.char))
  test.afterEach(({ page }) => setKeyboardSource(page))

  test('your keyboard comes first, the groups open on a click, and a name finds a key anywhere', async ({ page }) => {
    await page.goto('/settings?section=characters')
    const start = await resetPalette(page)
    expect(start.slice(0, 3)).toEqual(['ä', 'ö', 'ü'])

    const board = page.getByTestId('palette-order')
    await expect(board.getByTestId('palette-key')).toHaveCount(start.length)
    await expect(page.getByText('Drag to reorder, Backspace removes', { exact: true })).toBeVisible()
    const greek = page.locator('[data-testid="vocab-group"][data-group="Greek"]')
    expect((await board.boundingBox())!.y).toBeLessThan((await greek.boundingBox())!.y)

    // A group starts closed: its name, how many it holds and Add all, but none of its keys.
    const greekName = greek.getByRole('button', { name: 'Greek', exact: true })
    await expect(greekName).toHaveAttribute('aria-expanded', 'false')
    await expect(greek.getByTestId('group-count')).toHaveText('123')
    await expect(greek.getByRole('button', { name: 'Add all' })).toBeVisible()
    await expect(greek.getByTestId('glyph')).toHaveCount(0)
    await greekName.click()
    await expect(greekName).toHaveAttribute('aria-expanded', 'true')
    await expect(greek.getByTestId('glyph')).toHaveCount(123)

    // A name finds its keys in whichever groups hold them, and only those groups show.
    await page.getByLabel('Find a character').fill('long s')
    await expect.poll(() => glyphs(page)).toEqual(['ẛ', 'ſ', 'ẜ'])
    await expect(greek).toHaveCount(0)
    await page.getByTestId('glyph').filter({ hasText: 'ẜ' }).click()
    await expect.poll(async () => (await settings(page)).keyboard).toEqual([...start, 'ẜ'])
    await expect(board.getByTestId('palette-key').last()).toHaveAttribute('data-char', 'ẜ')

    await page.getByLabel('Find a character').fill('yogh')
    await expect(page.getByTestId('glyph')).toHaveCount(0)
    await expect(page.getByTestId('no-glyph-found')).toBeVisible()

    // The rest of the explanation waits behind one disclosure.
    const explained = page.getByText(/The model reads bytes/)
    await expect(explained).toBeHidden()
    await page.getByText('How this works').click()
    await expect(explained).toBeVisible()
  })

  test('the keys come from you or from the dataset, by a switch that says what each does', async ({ page }) => {
    await page.goto('/settings?section=characters')
    const mine = page.getByRole('button', { name: 'My keys', exact: true })
    const dataset = page.getByRole('button', { name: 'From the dataset', exact: true })
    const note = page.getByTestId('keyboard-source-note')
    await expect(mine).toHaveAttribute('aria-pressed', 'true')
    await expect(note).toHaveText('The line editor shows the keys below, in their order.')

    await dataset.click()
    await expect.poll(async () => (await settings(page)).keyboard_source).toBe('dataset')
    await expect(dataset).toHaveAttribute('aria-pressed', 'true')
    await expect(mine).toHaveAttribute('aria-pressed', 'false')
    await expect(note).toHaveText(
      'The line editor shows what the open dataset writes beyond a plain keyboard; the keys below stand in until it has been read.')
  })
})

test.describe('Scenario: reading the Schematismus printer marks', () => {
  // The corpus writes its marks as stand-in codepoints - U+2690 for the flag, U+33CB for
  // the ligature - whose ordinary Unicode shapes look nothing like the page. A subset of
  // the project's own face carries those 27 and no others.
  const MARKS = ['⚐', '㏋', 'Ⓑ', '⬯', 'ʘ']
  const MARKS_IN_ORDER = ['ʘ', '⊕', '①', '②', '③', '④', '⑤', '⑥', '⑦', '⑧', '⑨', '⑩', '⑪', '⑫', '⑬', '⑭', '⑮', 'Ⓑ', 'Ⓒ', 'Ⓚ', 'Ⓜ', '⚇', '⚐', '✕', '⬯', '㊵', '㏋']

  /** What the face draws for each character against what the fallback draws: a stamp of
   *  the rendered pixels, not the advance width. A hinted face rounds its advance to whole
   *  pixels, and on a machine whose fallback happens to round to the same figure the two
   *  widths agree while the glyphs do not - which is exactly the case that has to count. */
  async function glyphStamps(page: import('@playwright/test').Page, chars: string[],
                             face = 'Schematismus Marks') {
    return page.evaluate(async ({ probe, family }: { probe: string[]; family: string }) => {
      // A face with a unicode-range is fetched only once something in range is drawn, and
      // measuring does not wait for it: ask for it outright.
      await document.fonts.load(`40px "${family}"`, probe.join(''))
      await document.fonts.ready
      const canvas = document.createElement('canvas')
      canvas.width = 64
      canvas.height = 64
      const ctx = canvas.getContext('2d')!
      const stamp = (ch: string, font: string) => {
        ctx.clearRect(0, 0, 64, 64)
        ctx.font = font
        ctx.fillText(ch, 4, 48)
        const data = ctx.getImageData(0, 0, 64, 64).data
        let hash = 2166136261
        for (let i = 3; i < data.length; i += 4) hash = Math.imul(hash ^ data[i], 16777619) >>> 0
        return hash
      }
      return probe.map((ch) => ({
        ch,
        withFace: stamp(ch, `40px "${family}", monospace`),
        fallback: stamp(ch, '40px monospace'),
      }))
    }, { probe: chars, family: face })
  }

  test('the marks render in the project face, and nothing else does', async ({ page }) => {
    await page.goto('/settings?section=characters')
    await expect(page.getByRole('heading', { name: 'Schematismus', exact: true })).toBeVisible()

    expect(await page.evaluate(() => document.fonts.check('16px "Schematismus Marks"'))).toBe(true)

    // Each mark is drawn by the face, so what lands on the canvas differs from the fallback's.
    for (const { ch, withFace, fallback } of await glyphStamps(page, MARKS)) {
      expect(withFace, `${ch} should be drawn by the Schematismus face`).not.toBe(fallback)
    }
    // The subset stops there: ordinary text falls straight through to the reading font,
    // which is what keeps the face out of the way of every other character.
    for (const { ch, withFace, fallback } of await glyphStamps(page, ['a', 'ä', 'ſ', '§'])) {
      expect(withFace, `${ch} should be left to the reading font`).toBe(fallback)
    }
  })

  // The palette has offered the Latin Extended-D abbreviation letters all along with no
  // font behind them: JetBrains Mono's latin-ext declares U+A720-A7FF in its unicode-range
  // and ships none of it, so each of these was drawn by whatever the reader's machine
  // happened to carry, or by nothing at all.
  test('the abbreviation letters have a face of their own to fall back on', async ({ page }) => {
    await page.goto('/settings?section=characters')
    await expect(page.getByRole('heading', { name: 'Schematismus', exact: true })).toBeVisible()

    expect(await page.evaluate(() => document.fonts.check('16px "Abbreviation Marks"'))).toBe(true)

    // The suspension mark the Zollbuecher use, and the neighbours it sits with.
    for (const { ch, withFace, fallback } of
      await glyphStamps(page, ['ꝫ', 'ꝑ', 'ꝓ', 'ꝗ', 'ꝟ', 'ꝭ', 'ꝯ', 'ꝰ'], 'Abbreviation Marks')) {
      expect(withFace, `${ch} should be drawn by the abbreviation face`).not.toBe(fallback)
    }
    // And it stops there, so it cannot take ordinary text off the reading font.
    for (const { ch, withFace, fallback } of
      await glyphStamps(page, ['a', 'ä', 'ſ', '§', '€'], 'Abbreviation Marks')) {
      expect(withFace, `${ch} should be left to the reading font`).toBe(fallback)
    }

    // It is on the palette to be typed, in the group its neighbours are in.
    const special = page.locator('[data-testid="vocab-group"][data-group="Latin - special"]')
    await special.getByRole('button', { name: 'Latin - special', exact: true }).click()
    await expect(special.getByRole('button', { name: 'ꝫ', exact: true })).toHaveCount(1)
  })

  test('the marks are a set of their own, and reach the line editor', async ({ page }) => {
    const jobId = await seedCompletedJob(uniqueName('Marks'), 1, LANDSCAPE)
    const [pageId] = await jobPageIds(jobId)
    const palette = async () => (await (await page.request.get('/api/settings')).json()).keyboard

    await page.goto('/settings?section=characters')
    const base = await resetPalette(page)
    expect(base).toContain('ä')

    const group = page.locator('[data-testid="vocab-group"][data-group="Schematismus"]')
    await group.getByRole('button', { name: 'Schematismus', exact: true }).click()
    await expect(group.getByTestId('group-note')).toContainText('stand-in codepoints')
    // Listed once: the marks left the generic groups, where the same glyph would show twice.
    await expect(page.getByRole('button', { name: '⚐', exact: true })).toHaveCount(1)

    await group.getByRole('button', { name: 'Add all' }).click()
    await expect.poll(palette).toEqual([...base, ...MARKS_IN_ORDER])

    await openViewer(page, jobId, pageId)
    await page.getByTestId('line-text').first().click()
    await expect(page.getByTitle('Insert ⚐', { exact: true })).toBeVisible()
  })
})

test.describe('Scenario: putting keys on the buttons', () => {
  const bindings = (page: import('@playwright/test').Page) => async () =>
    (await (await page.request.get('/api/settings')).json()).hotkeys ?? {}

  const row = (page: import('@playwright/test').Page, command: string) =>
    page.locator(`[data-testid="hotkey-row"][data-command="${command}"]`)

  async function bind(page: import('@playwright/test').Page, command: string, key: string) {
    await row(page, command).getByTestId('hotkey-bind').click()
    await page.keyboard.press(key)
  }

  // Settings load before anything renders, and the bindings arrive with them - a key
  // pressed before that lands on a page that has not been told what it means yet.
  async function ready(page: import('@playwright/test').Page, path: string) {
    await page.goto(path)
    await expect(page.getByRole('link', { name: 'Models' })).toBeVisible()
  }

  test('the keyboard map shows what each key does and puts a command on a free key', async ({ page }) => {
    await page.goto('/settings?section=keys')
    const map = page.getByTestId('keyboard-map')
    await map.getByRole('button', { name: 'Both editors' }).click()
    // V selects in both editors by default; B is free there.
    await expect(map.locator('[data-testid="keyboard-key"][data-key="v"]')).toHaveAttribute('data-command', 'toolSelect')
    const free = map.locator('[data-testid="keyboard-key"][data-key="b"]')
    await expect(free).not.toHaveAttribute('data-command')

    await free.click()
    await page.getByTestId('keyboard-key-commands').locator('[data-testid="keyboard-key-command"][data-command="toolHand"]').click()
    await expect.poll(bindings(page)).toMatchObject({ toolHand: 'b' })
    await expect(free).toHaveAttribute('data-command', 'toolHand')
    await expect(row(page, 'toolHand').getByTestId('hotkey-bind')).toHaveText('B')

    // With Shift held the same keyboard shows the other layer: Shift+E erases.
    await map.getByTestId('keyboard-map-shift').click()
    await expect(map.locator('[data-testid="keyboard-key"][data-key="shift+e"]')).toHaveAttribute('data-command', 'toolErase')

    await row(page, 'toolHand').getByTestId('hotkey-clear').click()
    await expect.poll(async () => (await bindings(page)()).toolHand ?? '').toBe('')
  })

  test('every command a key can take is in reach, and a bound key names it in full', async ({ page }) => {
    await page.goto('/settings?section=keys')
    const map = page.getByTestId('keyboard-map')
    await map.getByRole('button', { name: 'Both editors' }).click()
    // H turns to the previous page by default; its key says so without cutting it off.
    const h = map.locator('[data-testid="keyboard-key"][data-key="h"]')
    await expect(h).toHaveAttribute('data-command', 'prevPage')
    await expect(h).toContainText('Prev. page')

    // The last of the editors' commands, at the foot of the list a key opens.
    const free = map.locator('[data-testid="keyboard-key"][data-key="b"]')
    await free.click()
    const list = page.getByTestId('keyboard-key-commands')
    await expect(list.getByTestId('keyboard-key-command')).toHaveCount(11)
    const last = list.locator('[data-testid="keyboard-key-command"][data-command="nextPage"]')
    await last.scrollIntoViewIfNeeded()
    await expect(last).toBeInViewport()
    await last.click()
    await expect.poll(bindings(page)).toMatchObject({ nextPage: 'b' })
    await expect(free).toHaveAttribute('data-command', 'nextPage')
    await expect(list).toHaveCount(0)

    // Back on L, where the other scenarios turn pages with it.
    await map.locator('[data-testid="keyboard-key"][data-key="l"]').click()
    await list.locator('[data-testid="keyboard-key-command"][data-command="nextPage"]').click()
    await expect.poll(bindings(page)).toMatchObject({ nextPage: 'l' })
  })

  test('a key bound to a button runs it, and only where the button is', async ({ page }) => {
    await page.goto('/settings?section=keys')
    await bind(page, 'goModels', 'F2')
    await expect.poll(bindings(page)).toMatchObject({ goModels: 'f2' })

    // The nav is on every page, so this one works from anywhere.
    await ready(page, '/')
    await page.keyboard.press('F2')
    await expect(page).toHaveURL(/\/models$/)

    // Dataset commands are offered by the dataset page alone. Bound, but with no button
    // on screen to run, the key does nothing rather than something surprising.
    await page.goto('/settings?section=keys')
    await bind(page, 'transcript', 'F4')
    await expect.poll(bindings(page)).toMatchObject({ transcript: 'f4' })
    await ready(page, '/models')
    await page.keyboard.press('F4')
    await expect(page).toHaveURL(/\/models$/)
  })

  test('the same key cannot run two commands: binding it moves it', async ({ page }) => {
    await page.goto('/settings?section=keys')
    await bind(page, 'goQueue', 'F7')
    await expect.poll(bindings(page)).toMatchObject({ goQueue: 'f7' })

    await bind(page, 'goSettings', 'F7')
    await expect.poll(bindings(page)).toMatchObject({ goSettings: 'f7', goQueue: '' })
    await expect(row(page, 'goQueue').getByTestId('hotkey-bind')).toHaveText('-')
    await expect(row(page, 'goSettings').getByTestId('hotkey-bind')).toHaveText('F7')

    await ready(page, '/')
    await page.keyboard.press('F7')
    await expect(page).toHaveURL(/\/people\/dev$/)
  })

  test('a saved key wins over a default on the same key', async ({ page }) => {
    const before = await bindings(page)()
    try {
      // D draws by default; this person had put the hand on it before that default existed.
      await page.request.patch('/api/settings', { data: { hotkeys: { toolHand: 'd' } } })
      await page.goto('/settings?section=keys')
      await expect(row(page, 'toolHand').getByTestId('hotkey-bind')).toHaveText('D')
      await expect(row(page, 'toolDraw').getByTestId('hotkey-bind')).toHaveText('-')
      await expect(row(page, 'toolSelect').getByTestId('hotkey-bind')).toHaveText('V')
    } finally {
      await page.request.patch('/api/settings', { data: { hotkeys: before } })
    }
  })

  test('a key with a fixed use cannot be bound', async ({ page }) => {
    const before = await bindings(page)()
    try {
      await page.request.patch('/api/settings', { data: { hotkeys: {} } })
      await page.goto('/settings?section=keys')
      const hand = row(page, 'toolHand')
      await bind(page, 'toolHand', '1')
      await expect(hand.getByRole('alert')).toHaveText('That key always picks a class. Press another one.')
      await page.keyboard.press('Control+z')
      await expect(hand.getByRole('alert')).toHaveText('That key always undoes or redoes. Press another one.')

      // Still waiting for a key: a free one is taken, and is the only thing saved.
      await page.keyboard.press('b')
      await expect(hand.getByTestId('hotkey-bind')).toHaveText('B')
      await expect(hand.getByRole('alert')).toHaveCount(0)
      await expect.poll(bindings(page)).toMatchObject({ toolHand: 'b' })

      const map = page.getByTestId('keyboard-map')
      await expect(map.locator('[data-testid="keyboard-key"][data-key="1"]')).toBeDisabled()
      await expect(map.locator('[data-testid="keyboard-key"][data-key="b"]')).toBeEnabled()
    } finally {
      await page.request.patch('/api/settings', { data: { hotkeys: before } })
    }
  })

  test('the page viewer and the map editor may put one key on different things', async ({ page }) => {
    await page.goto('/settings?section=keys')
    // A viewer command and a map command are never on screen together, so both keep F9.
    await bind(page, 'mapReduce', 'F9')
    await bind(page, 'rotateCw', 'F9')
    await expect.poll(bindings(page)).toMatchObject({ mapReduce: 'f9', rotateCw: 'f9' })
    await expect(row(page, 'mapReduce').getByTestId('hotkey-bind')).toHaveText('F9')
    await expect(row(page, 'rotateCw').getByTestId('hotkey-bind')).toHaveText('F9')
    await expect(row(page, 'rotateCw')).toContainText('also Map editor: Reduce polygons')

    // A command of both editors could meet either of them, so it takes the key off both.
    await bind(page, 'toolDraw', 'F9')
    await expect.poll(bindings(page)).toMatchObject({ toolDraw: 'f9', mapReduce: '', rotateCw: '' })
    await expect(row(page, 'mapReduce').getByTestId('hotkey-bind')).toHaveText('-')
  })

  test('the transcript keys are listed here, and one of them runs one command (#262)', async ({ page }) => {
    const jobId = await seedCompletedJob(uniqueName('Transcript keys'), 2)
    const before = await bindings(page)()
    const at = page.getByTestId('transcript-page-at')
    const openTranscript = async () => {
      await page.goto(`/jobs/${jobId}/transcript`)
      await expect(at).toHaveText(/^1 \/ 2 /)
    }
    try {
      await page.request.patch('/api/settings', { data: { hotkeys: {} } })
      await page.goto('/settings?section=keys')
      for (const [id, key] of [['transcriptNext', 'J'], ['transcriptPrev', 'K'], ['hitNext', 'N'], ['hitPrev', 'P'],
        ['readingRoom', 'F'], ['transcriptSearch', '/']]) {
        await expect(row(page, id).getByTestId('hotkey-bind')).toHaveText(key)
      }

      // A key of the transcript given to a command that runs anywhere is taken off the transcript.
      await bind(page, 'goModels', 'j')
      await expect(row(page, 'transcriptNext').getByTestId('hotkey-bind')).toHaveText('-')
      await bind(page, 'transcriptNext', 'b')
      await expect.poll(bindings(page)).toMatchObject({ goModels: 'j', transcriptNext: 'b' })

      await openTranscript()
      await page.keyboard.press('b')
      await expect(at).toHaveText(/^2 \/ 2 /)
      await page.keyboard.press('k')
      await expect(at).toHaveText(/^1 \/ 2 /)

      // On a German keyboard the slash is typed with Shift.
      await page.evaluate(() => document.body.dispatchEvent(
        new KeyboardEvent('keydown', { key: '/', shiftKey: true, bubbles: true, cancelable: true })))
      await expect(page.getByTestId('transcript-search')).toBeFocused()
      await page.getByTestId('transcript-search').blur()

      await page.keyboard.press('j')
      await expect(page).toHaveURL(/\/models$/)
    } finally {
      await page.request.patch('/api/settings', { data: { hotkeys: before } })
    }
  })

  test('with text selected a class key tags, and runs no command on the same key (#262)', async ({ page }) => {
    const jobId = await seedCompletedJob(uniqueName('Class key'), 1)
    await page.request.get(`/api/jobs/${jobId}/entities/classes`)
    const made = await page.request.post(`/api/jobs/${jobId}/entities/classes`,
      { data: { name: 'ship', bio_label: 'SHIP', shortcut: 'q' } })
    expect(made.status()).toBe(201)
    const before = await bindings(page)()
    try {
      await page.request.patch('/api/settings', { data: { hotkeys: { goModels: 'q' } } })
      await page.goto(`/jobs/${jobId}/entities`)
      await expect(page.getByTestId('entity-line').first()).toContainText('Sample Header line 1')
      await page.evaluate(() => {
        const text = document.querySelector('[data-entity-line-id] span')!.firstChild!
        const range = document.createRange()
        range.setStart(text, 0)
        range.setEnd(text, 6)
        const selection = window.getSelection()!
        selection.removeAllRanges()
        selection.addRange(range)
      })
      await page.getByTestId('entities-text').dispatchEvent('mouseup')
      await expect(page.getByTestId('entity-selection-hint')).toContainText('Sample')
      await page.keyboard.press('q')
      await expect(page.getByTestId('entity-row')).toHaveCount(1)
      await expect(page).toHaveURL(new RegExp(`/jobs/${jobId}/entities`))

      // With nothing selected the key is the command's again.
      await page.evaluate(() => window.getSelection()!.removeAllRanges())
      await expect(page.getByTestId('entity-selection-hint')).not.toContainText('"Sample"')
      await page.keyboard.press('q')
      await expect(page).toHaveURL(/\/models$/)
    } finally {
      await page.request.patch('/api/settings', { data: { hotkeys: before } })
    }
  })

  test('a key another entity class has cannot be given to a new one (#262)', async ({ page }) => {
    const jobId = await seedCompletedJob(uniqueName('Class key taken'), 1)
    await page.goto(`/jobs/${jobId}/entities`)
    await page.getByTestId('entities-manage-classes').click()
    await page.getByTestId('entity-class-new-name').fill('ship')
    await page.getByTestId('entity-class-new-bio').fill('SHIP')
    const add = page.getByTestId('entity-class-add')
    const key = page.getByTestId('entity-class-new-key')
    await key.fill('2')
    await expect(page.getByTestId('entity-class-key-taken')).toHaveText('The key 2 already tags placeName.')
    await expect(add).toBeDisabled()
    await key.fill('s')
    await expect(page.getByTestId('entity-class-key-taken')).toHaveCount(0)
    await add.click()
    await expect.poll(async () => (await (await page.request.get(`/api/jobs/${jobId}/entities/classes`)).json())
      .classes.find((c: { name: string }) => c.name === 'ship')?.shortcut).toBe('s')
  })

  test('a cleared key stops running its command', async ({ page }) => {
    await page.goto('/settings?section=keys')
    await bind(page, 'goModels', 'F8')
    await ready(page, '/')
    await page.keyboard.press('F8')
    await expect(page).toHaveURL(/\/models$/)

    await page.goto('/settings?section=keys')
    await row(page, 'goModels').getByTestId('hotkey-clear').click()
    await expect.poll(bindings(page)).toMatchObject({ goModels: '' })
    await ready(page, '/')
    await page.keyboard.press('F8')
    await expect(page).toHaveURL(/\/$/)
  })

  test('a plain letter typed into a field is text, not a command', async ({ page }) => {
    const jobId = await seedCompletedJob(uniqueName('Typing'), 1, LANDSCAPE)
    const [pageId] = await jobPageIds(jobId)

    await page.goto('/settings?section=keys')
    await bind(page, 'goModels', 'q')
    await expect.poll(bindings(page)).toMatchObject({ goModels: 'q' })

    await openViewer(page, jobId, pageId)
    await page.getByTestId('line-text').first().click()
    const field = page.getByTestId('line-editor')
    await field.fill('')
    await field.pressSequentially('quer')
    await expect(field).toHaveValue('quer')
    await expect(page).toHaveURL(new RegExp(`/pages/${pageId}`))
  })
})

test.describe('Scenario: what a freshly opened page shows', () => {
  // These are the signed-in user's settings on the backend, and every spec runs as the
  // same user: leaving them changed changes what every later spec's viewer opens with.
  test.afterEach(({ page }) => setPageOverlays(page))

  const overlays = (page: import('@playwright/test').Page) => async () =>
    (await (await page.request.get('/api/settings')).json()).page_overlays ?? null

  test('the overlays a page opens with are the ones chosen in Settings', async ({ page }) => {
    const jobId = await seedCompletedJob(uniqueName('Overlays'), 1, LANDSCAPE)
    const [pageId] = await jobPageIds(jobId)

    await page.goto('/settings?section=visibility')
    await expect(page.getByRole('heading', { name: 'Default visibility', exact: true })).toBeVisible()
    await expect(page.getByText('What a page shows when you open it.', { exact: false })).toHaveText(
      'What a page shows when you open it. An overlay you toggle in the viewer stays that way on the '
      + 'pages you go on to, until you leave the viewer.')
    await page.getByTestId('overlay-default-lines').check()
    await page.getByTestId('overlay-default-layout').uncheck()
    await expect.poll(overlays(page)).toEqual(
      { layout: false, lines: true, labels: true, confidence: false, order: false })

    await openViewer(page, jobId, pageId)
    const overlay = page.getByTestId('overlay-box')
    await expect(overlay.locator('svg polygon')).toHaveCount(6)
    await expect(overlay.locator('rect[data-id]')).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Lines', exact: true })).toHaveAttribute(
      'aria-pressed', 'true')

    // The same locator finds the boxes once the toolbar turns them on, so the count of
    // zero above is the preference at work rather than a selector that matches nothing.
    await page.getByRole('button', { name: 'Layout', exact: true }).click()
    await expect(overlay.locator('rect[data-id]')).toHaveCount(2)
  })

  test('switching an overlay in the viewer leaves the preference alone', async ({ page }) => {
    const jobId = await seedCompletedJob(uniqueName('Overlays'), 1, LANDSCAPE)
    const [pageId] = await jobPageIds(jobId)

    await page.goto('/settings?section=visibility')
    await page.getByTestId('overlay-default-order').check()
    await expect.poll(overlays(page)).toMatchObject({ order: true })

    await openViewer(page, jobId, pageId)
    await expect(page.getByTestId('overlay-box').locator('marker#ro-arrow')).toHaveCount(1)
    await page.getByRole('button', { name: 'Order' }).click()
    await expect(page.getByTestId('overlay-box').locator('marker#ro-arrow')).toHaveCount(0)

    await expect.poll(overlays(page)).toMatchObject({ order: true })
    await page.reload()
    await expect(page.getByTestId('overlay-box').locator('marker#ro-arrow')).toHaveCount(1)
  })
})

test.describe('Scenario: how Fill colours the lines', () => {
  test.afterEach(({ page }) => setLineFill(page, 'alternating'))

  test('one colour for every line, chosen in Settings and kept with the account', async ({ page }) => {
    const jobId = await seedCompletedJob(uniqueName('Line fill'), 1, LANDSCAPE)
    const [pageId] = await jobPageIds(jobId)
    const lines = page.getByTestId('view-line')
    const colours = async () => {
      await page.mouse.move(0, 0)
      return lines.evaluateAll((all) => all.map((line) => getComputedStyle(line).fill))
    }
    const showFilledLines = async () => {
      await openViewer(page, jobId, pageId)
      for (const name of ['Lines', 'Fill']) {
        const button = page.getByRole('button', { name, exact: true })
        if (await button.getAttribute('aria-pressed') !== 'true') await button.click()
      }
      await expect(lines).toHaveCount(6)
    }

    await showFilledLines()
    const [first, second, ...rest] = await colours()
    expect(second).not.toBe(first)
    expect(rest).toEqual([first, second, first, second])

    await page.goto('/settings?section=visibility')
    const choice = (name: string) => page.getByRole('group', { name: 'Fill colours of lines' })
      .getByRole('button', { name, exact: true })
    await expect(choice('Two colours in turn')).toHaveAttribute('aria-pressed', 'true')
    await choice('One colour').click()
    await expect(choice('One colour')).toHaveAttribute('aria-pressed', 'true')
    await expect.poll(async () => (await (await page.request.get('/api/settings')).json()).line_fill).toBe('single')

    await showFilledLines()
    const single = await colours()
    expect(single).toEqual(Array(6).fill(single[0]))
    expect(single[0]).not.toBe('none')
  })
})

test.describe('Scenario: a keyboard that fills itself', () => {
  // The source is the signed-in person's setting, and every spec runs as that person.
  test.afterEach(({ page }) => setKeyboardSource(page))

  const key = (page: import('@playwright/test').Page, char: string) =>
    page.getByTitle(`Insert ${char}`, { exact: true })

  test('the keys are what the dataset writes, not what you picked', async ({ page }) => {
    const jobId = await seedCompletedJob(uniqueName('Filled'), 1, LANDSCAPE)
    const [pageId] = await jobPageIds(jobId)
    const [first, second] = await pageLines(jobId, pageId)
    // ℥ is in no default palette, ½ is in every one: between them they say which palette
    // is on screen. The two lines spell the same letter the two ways a corpus holds it.
    await correctLine(first.id, 'Mitgl. der Staats-Haupt-Kassen-Pr\u00fcf. ⁊ ℥')
    await correctLine(second.id, 'Kassen-Pru\u0308f.')

    // Backend oracle: what the dataset writes that a keyboard cannot, decomposed - the
    // form the editor inserts - and each letter once however the corpus spells it.
    const held = await (await page.request.get(`/api/jobs/${jobId}/characters`)).json()
    expect(held.characters).toEqual(['u\u0308', '⁊', '℥'])

    await page.goto('/settings?section=characters')
    await page.getByRole('button', { name: 'From the dataset', exact: true }).click()
    await openViewer(page, jobId, pageId)
    await page.getByTestId('line-text').first().click()

    await expect(key(page, '℥')).toBeVisible()
    await expect(key(page, '⁊')).toBeVisible()
    await expect(key(page, 'u\u0308')).toHaveCount(1)
    await expect(key(page, '½')).toHaveCount(0)
  })

  test('a character typed into a correction is a key at once', async ({ page }) => {
    const jobId = await seedCompletedJob(uniqueName('Growing'), 1, LANDSCAPE)
    const [pageId] = await jobPageIds(jobId)
    const [first] = await pageLines(jobId, pageId)
    await correctLine(first.id, 'Pru\u0308f.')

    await page.goto('/settings?section=characters')
    await page.getByRole('button', { name: 'From the dataset', exact: true }).click()
    await openViewer(page, jobId, pageId)
    await page.getByTestId('line-text').first().click()
    await expect(key(page, 'u\u0308')).toBeVisible()
    await expect(key(page, '⚠')).toHaveCount(0)

    await page.getByTestId('line-editor').pressSequentially('⚠')

    await expect(key(page, '⚠')).toBeVisible()
  })

  test('your own picks stand in until the dataset has been read', async ({ page }) => {
    const jobId = await seedCompletedJob(uniqueName('Unread'), 1, LANDSCAPE)
    const [pageId] = await jobPageIds(jobId)

    await page.goto('/settings?section=characters')
    await page.getByRole('button', { name: 'From the dataset', exact: true }).click()
    await openViewer(page, jobId, pageId)
    await page.getByTestId('line-text').first().click()

    // The stub reads plain ASCII, so the dataset offers nothing and the palette is yours.
    await expect(key(page, '½')).toBeVisible()
  })
})

test.describe('Scenario: adding a character the palette already holds', () => {
  test('a pasted decomposed umlaut is the same key as the one in the grid', async ({ page }) => {
    const palette = async () => (await (await page.request.get('/api/settings')).json()).keyboard
    await page.goto('/settings?section=characters')
    const base = await resetPalette(page)
    expect(base).toContain('ä')

    // Corpus text arrives decomposed: a, then a combining diaeresis.
    await page.getByTestId('custom-glyphs').fill('ä')
    await page.getByRole('button', { name: 'Add', exact: true }).click()

    await expect(page.getByTestId('custom-glyphs')).toHaveValue('')
    // A character the palette lacks, added after it: once that save has landed, anything
    // the umlaut added would have landed before it.
    await page.getByTestId('custom-glyphs').fill('Ꙭ')
    await page.getByRole('button', { name: 'Add', exact: true }).click()
    await expect.poll(palette).toContain('Ꙭ')
    expect(await palette()).toEqual([...base, 'Ꙭ'])

    await page.getByTestId('palette-reset').click()
    await expect.poll(palette).toEqual(base)
  })
})
