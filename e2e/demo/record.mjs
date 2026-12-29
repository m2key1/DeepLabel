import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, devices } from '@playwright/test'
import { Scene } from './scene.mjs'

const APP = process.env.E2E_FRONTEND_URL ?? 'http://localhost:8090'
const API = `http://localhost:${process.env.E2E_BACKEND_PORT ?? 8001}`
const CONTAINER = process.env.DEMO_BACKEND_CONTAINER ?? 'deeplabel-e2e-backend'
const HERE = fileURLToPath(new URL('.', import.meta.url))
const OUT = process.env.DEMO_OUT ?? join(HERE, '../../docs/images')
const DESKTOP = { viewport: { width: 1200, height: 740 }, deviceScaleFactor: 2 }
const TABLET = { viewport: { width: 1180, height: 820 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true }
const PHONE = { ...devices['Pixel 7'], viewport: { width: 390, height: 780 }, deviceScaleFactor: 2 }

// The ornate title of the recipe page, as a hand would trace around it.
const MISSED = {
  text: 'Paaddings &',
  outline: [
    [0.364, 0.045], [0.377, 0.031], [0.406, 0.019], [0.455, 0.016], [0.496, 0.019], [0.507, 0.036],
    [0.509, 0.050], [0.535, 0.055], [0.576, 0.052], [0.622, 0.051], [0.668, 0.051], [0.680, 0.062],
    [0.691, 0.075], [0.712, 0.080], [0.713, 0.090], [0.679, 0.090], [0.648, 0.079], [0.593, 0.079],
    [0.518, 0.080], [0.443, 0.081], [0.391, 0.079], [0.367, 0.067], [0.363, 0.049],
  ],
}

const wait = (ms) => new Promise((done) => setTimeout(done, ms))

async function api(path, options = {}) {
  const headers = { 'X-Auth-User': 'demo', 'X-Auth-Role': 'admin', 'X-Frontend-Secret': 'e2e-secret', ...options.headers }
  const response = await fetch(`${API}${path}`, { ...options, headers })
  if (!response.ok) throw new Error(`${options.method ?? 'GET'} ${path}: ${response.status} ${await response.text()}`)
  return response.json()
}

const send = (method, path, body) => api(path, {
  method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
})

// An import carries no confidences, so the model's own are written in from the archive.
const FILL_CONFIDENCES = `
import json, sqlite3, sys, zipfile, io
job, archive = sys.argv[1], sys.stdin.buffer.read()
page = json.loads(zipfile.ZipFile(io.BytesIO(archive)).read('job.json'))['pages'][0]
lines = [line for element in page['elements'] for line in element['lines']]
read = [(line['confidence'], json.dumps(line['conf_profile']) if line.get('conf_profile') else None) for line in lines]
db = sqlite3.connect('/data/app.db', timeout=20)
ids = [row[0] for row in db.execute('''SELECT l.id FROM lines l JOIN elements e ON e.id = l.element_id
    JOIN pages p ON p.id = e.page_id WHERE p.job_id = ? ORDER BY e.order_idx, l.order_idx''', (job,))]
assert len(ids) == len(read), (len(ids), len(read))
db.executemany('UPDATE lines SET confidence = ?, conf_profile = ? WHERE id = ?', [(*pair, id) for pair, id in zip(read, ids)])
db.commit()
`

async function seed(name, archive) {
  const zip = readFileSync(join(HERE, archive))
  const form = new FormData()
  form.append('name', name)
  form.append('file', new File([zip], archive))
  const imported = await api('/api/jobs/import', { method: 'POST', body: form })
  const jobId = imported.job_id ?? imported.id
  let job
  do {
    await wait(300)
    job = await api(`/api/jobs/${jobId}`)
  } while (job.status !== 'done')
  execFileSync('docker', ['exec', '-i', CONTAINER, 'python', '-c', FILL_CONFIDENCES, jobId], { input: zip })
  await send('PUT', `/api/jobs/${jobId}/rights`, {
    status: 'http://creativecommons.org/publicdomain/mark/1.0/', credit: 'Wellcome Collection',
  })
  return { jobId, pageId: job.pages[0].id }
}

const removeEarlier = async (name) => {
  const jobs = await api('/api/jobs')
  for (const job of jobs.filter((j) => j.name === name)) await api(`/api/jobs/${job.id}`, { method: 'DELETE' })
}

async function open(browser, options, path, theme = 'light') {
  const context = await browser.newContext(options)
  await context.addInitScript((t) => localStorage.setItem('deeplabel.theme', t), theme)
  const page = await context.newPage()
  // The first visit goes through the sign-in and lands on the dashboard.
  await page.goto(APP)
  await page.getByTestId('jobs-scroller').waitFor()
  await page.goto(`${APP}${path}`)
  await page.evaluate(() => document.fonts.ready)
  return page
}

const row = (page, text) => page.getByTestId('line-row').filter({ hasText: text })

const middle = async (locator, across = 0.5) => {
  const box = await locator.boundingBox()
  return [box.x + box.width * across, box.y + box.height / 2]
}

/** A smooth way through the points, with `steps` of its own between each two (Catmull-Rom). */
const smooth = (points, steps = 5) => points.slice(0, -1).flatMap((from, i) => {
  const [before, to, after] = [points[i - 1] ?? from, points[i + 1], points[i + 2] ?? points[i + 1]]
  return Array.from({ length: steps }, (_, k) => {
    const t = k / steps
    return [0, 1].map((axis) => 0.5 * (2 * from[axis] + (to[axis] - before[axis]) * t
      + (2 * before[axis] - 5 * from[axis] + 4 * to[axis] - after[axis]) * t ** 2
      + (3 * from[axis] - before[axis] - 3 * to[axis] + after[axis]) * t ** 3))
  })
}).concat([points.at(-1)])

/** Where a word stands on the screen, so it can be selected as a person does. */
const wordBox = (page, line, word) => page.getByTestId('entity-line').filter({ hasText: line }).evaluate((el, w) => {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const at = node.data.indexOf(w)
    if (at < 0) continue
    const range = document.createRange()
    range.setStart(node, at)
    range.setEnd(node, at + w.length)
    const { x, y, width, height } = range.getBoundingClientRect()
    return { x, y, width, height }
  }
  throw new Error(`no "${w}" in the line`)
}, word)

async function openPage(browser, options, { jobId, pageId }, theme) {
  const page = await open(browser, options, `/jobs/${jobId}/pages/${pageId}`, theme)
  await page.getByRole('button', { name: 'Labels', exact: true }).click()
  await page.getByRole('button', { name: 'Lines', exact: true }).click()
  await page.mouse.move(600, 86)
  await wait(2500)
  return page
}

async function correcting(browser, dataset) {
  const page = await openPage(browser, DESKTOP, dataset)
  const scene = new Scene(page)
  await scene.show()
  scene.hold(700)
  const misread = await middle(row(page, 'Wilk, mix'), 0.45)
  scene.lookAt({ x: 540, y: 330, zoom: 1.4 }, 1300)
  await scene.moveTo(...misread)
  scene.hold(700)
  await scene.click()
  scene.hold(500)
  await scene.press('Home')
  scene.hold(350)
  await scene.press('Delete')
  scene.hold(300)
  await scene.type('M')
  scene.hold(1500)
  for (let i = 0; i < 4; i++) {
    await scene.press('Shift+Enter', 'Shift + Enter: checked, next line')
    if (i === 1) scene.lookAt(null, 1300)
    scene.hold(i ? 750 : 1000)
  }
  scene.hold(1200)
  await scene.render(browser, join(OUT, 'demo-correct.avif'), 1200)
  await page.context().close()
}

/** What the models found, one button of the toolbar at a time. */
async function looking(browser, dataset) {
  const page = await open(browser, DESKTOP, `/jobs/${dataset.jobId}/pages/${dataset.pageId}`)
  const button = (name) => page.getByRole('button', { name, exact: true })
  await button('Layout').click()
  await button('Labels').click()
  await page.mouse.move(600, 86)
  await wait(2500)
  const scene = new Scene(page)
  await scene.show()
  scene.hold(500)
  scene.lookAt({ x: 410, y: 270, zoom: 1.45 }, 1300)
  const press = async (name, look) => {
    await scene.moveTo(...await middle(button(name)))
    scene.hold(120)
    await scene.click()
    scene.hold(look)
  }
  await press('Layout', 1500)
  await press('Lines', 1500)
  await press('Lines', 0)
  await press('Order', 1900)
  await press('Order', 0)
  await press('Layout', 0)
  await press('Lines', 500)
  await press('Confidence', 2200)
  scene.lookAt(null, 1200)
  scene.hold(2300)
  await scene.render(browser, join(OUT, 'demo-views.avif'), 1200)
  await page.context().close()
}

/** A pen on a tablet: the title no line was found for is traced around by hand. */
async function drawing(browser, { jobId, pageId }) {
  const found = await api(`/api/jobs/${jobId}/pages/${pageId}`)
  const title = found.elements.flatMap((element) => element.lines).find((line) => line.text === MISSED.text)
  await api(`/api/lines/${title.id}`, { method: 'DELETE' })
  const page = await open(browser, TABLET, `/jobs/${jobId}/pages/${pageId}`)
  await page.getByRole('button', { name: /^Edit/ }).click()
  await page.getByTestId('line-pen-polygon').waitFor()
  for (const name of ['Layout', 'Labels']) await page.getByRole('button', { name, exact: true }).click()
  await page.getByTitle('Enlarge - collapse the OCR panel').click()
  await wait(2500)
  const scene = new Scene(page, { pen: await page.context().newCDPSession(page) })
  await scene.show()
  scene.hold(700)
  const scan = await page.getByTestId('overlay-box').boundingBox()
  const outline = smooth(MISSED.outline).map(([x, y]) => [scan.x + x * scan.width, scan.y + y * scan.height])
  const pen = await middle(page.getByTestId('line-pen-polygon'))
  scene.glide(...pen)
  await scene.stroke([pen])
  scene.hold(300)
  scene.lookAt({ x: scan.x + scan.width * 0.53, y: scan.y + scan.height * 0.12, zoom: Math.max(1.3, Math.min(2.3, 1500 / scan.width)) }, 1300)
  scene.glide(...outline[0])
  scene.hold(500)
  await scene.stroke(outline)
  scene.hold(200)
  scene.glide(scan.x + scan.width * 0.72, scan.y + scan.height * 0.33)
  scene.hold(1300)
  scene.lookAt(null, 1200)
  scene.hold(2600)
  await scene.render(browser, join(OUT, 'demo-pen.avif'), 1000)
  await page.context().close()
}

/** The picture at the top of the README, in both themes. */
async function still(browser, dataset) {
  for (const theme of ['light', 'dark']) {
    const page = await openPage(browser, { viewport: { width: 1440, height: 860 }, deviceScaleFactor: 1.5 }, dataset, theme)
    await row(page, 'Milk, mix').hover()
    await wait(1200)
    const png = await page.screenshot()
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', '-', '-quality', '88', join(OUT, `page-${theme}.webp`)], { input: png })
    await page.context().close()
  }
}

async function tagging(browser, { jobId }) {
  const { templates } = await api('/api/entity-templates')
  await send('POST', `/api/jobs/${jobId}/entities/classes/apply-template`, { template_id: templates[0].id })
  const page = await open(browser, DESKTOP, `/jobs/${jobId}/entities`)
  await page.getByTestId('entity-line').first().waitFor()
  await wait(1500)
  const scene = new Scene(page)
  await scene.show()
  scene.hold(600)
  const tag = async (line, word) => {
    const at = await wordBox(page, line, word)
    const y = at.y + at.height / 2
    await scene.moveTo(at.x + 1, y)
    await page.mouse.down()
    for (let step = 1; step <= 6; step++) await scene.drag(at.x + at.width * step / 6, y)
    await page.mouse.up()
    await scene.show(200)
    scene.hold(350)
    await scene.press('2', '2: place')
    scene.hold(850)
  }
  scene.lookAt({ x: 800, y: 354, zoom: 1.4 }, 1300)
  await tag('Feierlichkeiten in Glasgow', 'Glasgow')
  await tag('oder Edinburg', 'Edinburg')
  await tag('dem Loch Ketturin', 'Loch Ketturin')
  scene.lookAt(null, 1200)
  await scene.moveTo(...await middle(page.getByTestId('entity-row').filter({ hasText: 'Loch Ketturin' }).getByTestId('entity-tag-all')))
  scene.hold(250)
  await scene.click(900)
  scene.hold(500)
  await scene.moveTo(...await middle(page.getByTestId('confirm-action')))
  scene.hold(350)
  await scene.click(900)
  scene.hold(700)
  await scene.moveTo(...await middle(page.getByTestId('entity-confirm')))
  scene.hold(250)
  await scene.click(900)
  scene.hold(1900)
  await scene.render(browser, join(OUT, 'demo-tag.avif'), 1200)
  await page.context().close()
}

async function onThePhone(browser, { jobId, pageId }) {
  const page = await open(browser, PHONE, `/jobs/${jobId}/pages/${pageId}`)
  const line = row(page, 'Take the kinds')
  await line.waitFor()
  await line.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await wait(1500)
  const scene = new Scene(page)
  await scene.show()
  scene.hold(900)
  await scene.tap(...await middle(page.getByText('Take the kinds')))
  scene.hold(1000)
  await scene.press('Home')
  scene.hold(200)
  for (let i = 0; i < 9; i++) {
    await scene.press('ArrowRight')
    scene.hold(45)
  }
  scene.hold(300)
  await scene.press('Delete')
  scene.hold(250)
  await scene.type('R')
  scene.hold(1200)
  await scene.press('Shift+Enter')
  scene.hold(2000)
  await scene.render(browser, join(OUT, 'demo-phone.avif'), 520)
  await page.context().close()
}

const DEMOS = [
  ['Medicinal-Schematismus 1896', 'schematismus.zip', [looking]],
  ['Coley family recipes', 'recipes.zip', [correcting, still, onThePhone]],
  ['Coley recipes, by pen', 'recipes.zip', [drawing]],
  ['Varrentrapp, Tagebuch 1839', 'travel-diary.zip', [tagging]],
]

// Named recordings only, as in `node demo/record.mjs looking drawing`; all of them without a name.
const wanted = process.argv.slice(2)
mkdirSync(OUT, { recursive: true })
const browser = await chromium.launch()
try {
  const chosen = DEMOS
    .map(([name, archive, every]) => [name, archive, every.filter((run) => !wanted.length || wanted.includes(run.name))])
    .filter(([, , recordings]) => recordings.length)
  // Every import first: the app's header names the job at work, on every page.
  const datasets = await Promise.all(chosen.map(async ([name, archive]) => {
    await removeEarlier(name)
    return seed(name, archive)
  }))
  // Browsers signing in side by side on a fresh stack would race to create the one account (#241).
  await fetch(`${APP}/api/login`)
  await Promise.all(chosen.map(async ([, , recordings], i) => {
    for (const run of recordings) await run(browser, datasets[i])
  }))
} finally {
  await browser.close()
}
