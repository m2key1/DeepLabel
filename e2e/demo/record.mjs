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
const PHONE = { ...devices['Pixel 7'], viewport: { width: 390, height: 780 }, deviceScaleFactor: 2 }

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
read = [line['confidence'] for element in page['elements'] for line in element['lines']]
db = sqlite3.connect('/data/app.db', timeout=20)
ids = [row[0] for row in db.execute('''SELECT l.id FROM lines l JOIN elements e ON e.id = l.element_id
    JOIN pages p ON p.id = e.page_id WHERE p.job_id = ? ORDER BY e.order_idx, l.order_idx''', (job,))]
assert len(ids) == len(read), (len(ids), len(read))
db.executemany('UPDATE lines SET confidence = ? WHERE id = ?', zip(read, ids))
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
  ['Coley family recipes', 'recipes.zip', [correcting, still, onThePhone]],
  ['Varrentrapp, Tagebuch 1839', 'travel-diary.zip', [tagging]],
]

mkdirSync(OUT, { recursive: true })
const browser = await chromium.launch()
try {
  await Promise.all(DEMOS.map(async ([name, archive, recordings]) => {
    await removeEarlier(name)
    const dataset = await seed(name, archive)
    for (const run of recordings) await run(browser, dataset)
  }))
} finally {
  await browser.close()
}
