// Exercise the built Web app with a temporary browser profile and synthetic responses.
// Run after the frontend build, with the desktop check package's locked Playwright.
const { chromium, firefox, webkit } = require('playwright-core')
const { readFile, readdir, mkdir } = require('node:fs/promises')
const { join } = require('node:path')
const assert = require('node:assert/strict')

const origin = 'http://127.0.0.1:41999'
const date = '2026-01-01T00:00:00Z'
const notes = ['矩阵求和 · 逐列计算每一组数据', 'A separate note about the same collection', '离散数学与图论'].map(
  (contentText, i) => ({ id: i + 1, contentText, contentType: 'TEXT', version: 0, createdAt: date, updatedAt: date })
)
const links = [0, 1].map(i => ({
  id: i + 1, sourceAtomId: i + 1, sourceText: notes[i].contentText, targetAtomId: i + 2,
  targetText: notes[i + 1].contentText, similarity: 1, createdAt: date, reason: 'Untrusted server summary',
  origin: i ? 'AUTO' : 'MANUAL', status: i ? 'PENDING' : 'CONFIRMED',
}))

async function testViewport(browser, assets, language, width, height) {
  const context = await browser.newContext({
    viewport: { width, height }, hasTouch: true, locale: language === 'zh' ? 'en-US' : 'zh-CN',
    serviceWorkers: 'block', reducedMotion: 'reduce',
  })
  const errors = []
  const shots = process.env.AETHER_TEST_SHOTS
  const reasons = {
    zh: ['手动建立连接', '内容语义相近，疑似相关'],
    en: ['Linked manually', 'Suggested based on similar content'],
  }
  try {
    await context.addInitScript(lang => {
      localStorage.setItem('aether.settings.v1', JSON.stringify({ language: lang }))
    }, language)
    await context.route('**/*', async route => {
      const request = route.request()
      const url = new URL(request.url())
      if (url.origin !== origin || request.method() !== 'GET') {
        errors.push('Unexpected request')
        return route.abort()
      }
      const path = url.pathname
      if (assets.has(path)) return route.fulfill(assets.get(path))
      const ok = data => route.fulfill({ json: { code: 0, data, message: 'OK', timestamp: date } })
      if (path === '/api/ping') return ok({ status: 'Aether Core-Zero Online' })
      if (path === '/api/v1/capabilities') return ok({
        libraryId: '11223344-1111-4321-8000-123456789012', epoch: '1', protocolVersion: 1,
        features: ['atom-create-v1', 'atom-version-v1', 'atom-delete-v1'],
      })
      if (path === '/api/v1/atoms' || path === '/api/v1/connections') {
        const content = path.endsWith('atoms') ? notes : links
        return ok({ content, page: 0, size: Number(url.searchParams.get('size') ?? 100),
          totalPages: 1, totalElements: content.length })
      }
      if (path === '/favicon.ico') return route.fulfill({ status: 204 })
      errors.push('Unexpected path ' + path)
      return route.abort()
    })
    const page = await context.newPage()
    page.setDefaultTimeout(20000)
    page.on('pageerror', e => errors.push(e.message))
    page.on('console', message => {
      if (['warning', 'error'].includes(message.type())) errors.push(message.text().slice(0, 300))
    })
    page.on('crash', () => errors.push('Page crashed'))
    await page.goto(origin)
    await page.locator('.status .dot.ok').first().waitFor()
    await page.locator('.sync-toggle .dot.ok').waitFor()
    await page.locator('.atom-content').first().waitFor()
    const draft = '尚未提交的草稿'
    await page.locator('form.composer textarea').fill(draft)
    await page.getByRole('tab').nth(1).tap()
    await page.locator('.conn-path').nth(1).waitFor()
    await page.evaluate(async () => {
      await document.fonts.ready
      window.scrollTo(0, 0)
      await new Promise(requestAnimationFrame)
    })
    if (shots) {
      await mkdir(shots, { recursive: true })
      await page.screenshot({ path: join(shots, language + '-' + width + '.png'), fullPage: true, animations: 'disabled' })
    }
    assert.equal(await page.getByRole('tab').nth(1).innerText(), language === 'zh' ? '连接发现' : 'Connections')
    const layout = await page.evaluate(() => {
      const rect = el => el.getBoundingClientRect()
      const icons = [...document.querySelectorAll('.topbar .icon-btn')].map(rect)
      const controls = [...document.querySelectorAll('.topbar .icon-btn, .header-signals > .status')]
      const obscured = controls.filter(el => {
        const box = rect(el)
        const top = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)
        return box.left < 0 || box.top < 0 || box.right > innerWidth || box.bottom > innerHeight ||
          !el.contains(top) || el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1
      }).map(el => el.className)
      const targets = '.topbar button:not(dialog *), .tabs button, .conn-actions button, .pagination button'
      const small = [...document.querySelectorAll(targets)].filter(el => {
        const box = rect(el)
        return box.width > 0 && (box.width < 43.9 || box.height < 43.9)
      }).map(el => el.className)
      return {
        controls: controls.length, obscured,
        header: rect(document.querySelector('.topbar')).height,
        together: icons.length === 2 && Math.abs(icons[0].top - icons[1].top) < 1,
        paths: [...document.querySelectorAll('.conn-path')].map(el => rect(el).width / rect(el.parentNode).width),
        overflow: document.documentElement.scrollWidth - innerWidth, small,
      }
    })
    const trace = JSON.stringify({ language, width, ...layout })
    assert.equal(layout.overflow, 0, trace)
    assert.equal(layout.controls, 4, trace)
    assert.deepEqual(layout.obscured, [], trace)
    assert(layout.together && layout.header <= 136, trace)
    assert(layout.paths.length === 2 && layout.paths.every(ratio => ratio >= 0.86), trace)
    assert.deepEqual(layout.small, [], trace)
    await page.getByRole('button', { name: language === 'zh' ? '设置' : 'Settings', exact: true }).tap()
    const settings = page.locator('.settings[role="dialog"]')
    await settings.waitFor()
    // Measure after the opening scale animation, even without screenshots in CI.
    await settings.evaluate(async el => {
      await document.fonts.ready
      await Promise.all(el.getAnimations().map(animation => animation.finished))
      await new Promise(requestAnimationFrame)
    })
    if (shots && width === 320) {
      await page.screenshot({ path: join(shots, language + '-settings.png'), animations: 'disabled' })
    }
    const bounds = await settings.evaluate(el => ({
      overflow: el.scrollWidth - el.clientWidth,
      small: [...el.querySelectorAll('button')].filter(b => {
        const box = b.getBoundingClientRect()
        return box.width < 43.9 || box.height < 43.9
      }).map(b => [b.className, b.getBoundingClientRect().width, b.getBoundingClientRect().height]),
    }))
    assert.deepEqual(bounds, { overflow: 0, small: [] })
    const summaries = page.locator('.atom-item .meta .meta-item:first-child')
    assert.deepEqual(await summaries.allTextContents(), reasons[language])
    const other = language === 'zh' ? 'en' : 'zh'
    for (const next of [other, language]) {
      await settings.getByRole('button', { name: next === 'zh' ? '简体中文' : 'English', exact: true }).tap()
      await page.waitForFunction(lang => document.documentElement.lang.startsWith(lang), next)
      assert.deepEqual(await summaries.allTextContents(), reasons[next])
    }
    await settings.locator('.settings-head button').tap()
    await settings.waitFor({ state: 'hidden' })
    await page.locator('.sync-toggle').tap()
    await page.locator('dialog.sync-dialog[open]').waitFor()
    await page.locator('dialog.sync-dialog .settings-head button').tap()
    await page.locator('dialog.sync-dialog').waitFor({ state: 'hidden' })
    await page.getByRole('tab').nth(2).tap()
    await page.locator('.graph-canvas canvas').first().waitFor()
    await page.locator('.graph-search input').fill('离散')
    await page.locator('.graph-search-item').tap()
    await page.waitForFunction(() => document.querySelector('.graph-search input')?.value === '')
    await page.getByRole('tab').first().tap()
    assert.equal(await page.locator('form.composer textarea').inputValue(), draft)
    assert.deepEqual(errors, [])
    console.log('PASS narrow viewport', trace)
  } catch (error) {
    console.error('Failed viewport', language, width, height, errors)
    throw error
  } finally {
    await context.close()
  }
}

async function main() {
  const dir = join(__dirname, '../../frontend/dist')
  const assets = new Map([['/', { contentType: 'text/html; charset=utf-8', body: await readFile(join(dir, 'index.html')) }]])
  for (const name of await readdir(join(dir, 'assets'))) {
    if (!/\.(js|css)$/.test(name)) continue
    assets.set('/assets/' + name, {
      contentType: name.endsWith('.js') ? 'text/javascript' : 'text/css',
      body: await readFile(join(dir, 'assets', name)),
    })
  }
  const type = { chromium, firefox, webkit }[process.env.AETHER_TEST_BROWSER || 'chromium']
  const browser = await type.launch({
    headless: true,
    ...(type === chromium ? { executablePath: process.env.CHROME_BIN, args: [
      '--disable-background-networking', '--disable-extensions', '--disable-sync', '--disable-component-update',
      '--disable-crashpad-for-testing', '--disable-crash-reporter', '--noerrdialogs', '--disable-gpu',
    ] } : {}),
  })
  try {
    console.log('Browser', type.name(), browser.version())
    for (const [w, h] of [[320, 568], [360, 740], [390, 844], [412, 860], [768, 1024], [844, 390]]) {
      for (const lang of ['zh', 'en']) await testViewport(browser, assets, lang, w, h)
    }
  } finally {
    await browser.close()
  }
}

main().catch(error => { console.error(error); process.exitCode = 1 })
