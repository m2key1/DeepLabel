import { test, expect } from '../helpers/test'

const PAGE_POLICY =
  "default-src 'self'; connect-src 'self' blob:; font-src 'self' data:; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; object-src 'none'; " +
  "base-uri 'none'; form-action 'self'; frame-ancestors 'none'"

test.describe('what every answer tells the browser', () => {
  for (const path of ['/', '/jobs/anything', '/api/jobs', '/api/me', '/api/no-such-route']) {
    test(`${path} may not be framed, sniffed or run foreign code`, async ({ request }) => {
      const headers = (await request.get(path)).headers()
      expect(headers['content-security-policy']).toBe(PAGE_POLICY)
      expect(headers['x-frame-options']).toBe('DENY')
      expect(headers['x-content-type-options']).toBe('nosniff')
      expect(headers['referrer-policy']).toBe('no-referrer')
      expect(headers['server']).toBe('nginx')
    })
  }

  test('HTTPS is asked for only by an answer that came over it', async ({ request }) => {
    const over = async (proto: string) =>
      (await request.get('/', { headers: { 'X-Forwarded-Proto': proto } })).headers()['strict-transport-security']
    expect(await over('https')).toBe('max-age=31536000')
    expect(await over('http')).toBeUndefined()
  })

  test('the entry page is asked for anew and its bundles are kept', async ({ request }) => {
    const entry = await request.get('/')
    expect(entry.headers()['cache-control']).toBe('no-cache')
    const bundle = /src="(\/assets\/[^"]+\.js)"/.exec(await entry.text())![1]
    expect((await request.get(bundle)).headers()['cache-control']).toBe('public, max-age=31536000, immutable')
  })

  test('the API documentation still draws under its own policy', async ({ page }) => {
    await page.route('https://cdn.jsdelivr.net/**', (route) =>
      route.request().url().endsWith('.js')
        ? route.fulfill({
            contentType: 'text/javascript',
            body: 'window.SwaggerUIBundle = Object.assign(() => { document.title = "drawn" }, { presets: {}, SwaggerUIStandalonePreset: {} })',
          })
        : route.fulfill({ contentType: 'text/css', body: '' }),
    )
    await page.goto('/docs')
    await expect(page).toHaveTitle('drawn')
  })
})

test('a route that needs no session takes no large body', async ({ request }) => {
  const send = (size: number) =>
    request.post('/api/sign-in', { headers: { 'Content-Type': 'application/json' }, data: Buffer.alloc(size, 'x') })
  expect((await send(9 * 1024 * 1024)).status()).toBe(413)
  expect((await send(1024)).status()).toBe(422)
})
