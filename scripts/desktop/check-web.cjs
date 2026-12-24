// Exercise the built Web app with a temporary browser profile and synthetic responses.
// Run after the frontend build, with the desktop check package's locked Playwright.
const { chromium, firefox, webkit } = require('playwright-core')
const { readFile, readdir, mkdir } = require('node:fs/promises')
const { join } = require('node:path')
const assert = require('node:assert/strict')

const { createServer } = require('node:http')
const { once } = require('node:events')
const date = '2026-01-01T00:00:00Z'
const notes = ['矩阵求和 · 逐列计算每一组数据', 'A separate note about the same collection', '离散数学与图论'].map(
  (contentText, i) => ({ id: i + 1, contentText, contentType: 'TEXT', version: 0, createdAt: date, updatedAt: date })
)
const links = [0, 1].map(i => ({
  id: i + 1, sourceAtomId: i + 1, sourceText: notes[i].contentText, targetAtomId: i + 2,
  targetText: notes[i + 1].contentText, similarity: 1, createdAt: date, reason: 'Untrusted server summary',
  origin: i ? 'AUTO' : 'MANUAL', status: i ? 'PENDING' : 'CONFIRMED',
}))

// A real ephemeral origin also exercises module loading, HTTP and IndexedDB.
// Avoid intercepting the initial navigation through the browser automation protocol.
async function serve(assets, errors, draft, graphFailures = 0) {
  const libraryId = '11223344-1111-4321-8000-123456789012'
  const rows = [...notes]
  const creates = []
  const requests = []
  let origin
  const server = createServer(async (req, res) => {
    try {
      assert.equal('http://' + req.headers.host, origin)
      const url = new URL(req.url, origin)
      assert.equal(url.origin, origin)
      const path = url.pathname
      requests.push(req.method + ' ' + path)
      res.setHeader('Cache-Control', 'no-store')
      res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; form-action 'none'; base-uri 'none'")
      const ok = (data, status = 200) => {
        res.writeHead(status, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ code: 0, data, message: 'OK', timestamp: date }))
      }
      if (path.startsWith('/api/v1/') && path !== '/api/v1/capabilities') {
        assert.equal(req.headers['x-library-id'], libraryId)
        assert.equal(req.headers['x-library-epoch'], '1')
      }
      if (req.method === 'POST' && path === '/api/v1/atoms') {
        assert.equal(req.headers.origin, origin)
        const key = req.headers['idempotency-key']
        assert.match(key, /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i)
        assert.equal(creates.length, 0, 'duplicate delivery')
        creates.push(key)
        let body = ''
        req.setEncoding('utf8')
        for await (const chunk of req) { body += chunk; assert(body.length < 4096) }
        const payload = JSON.parse(body)
        assert.deepEqual(payload, { contentText: draft, contentType: 'TEXT' })
        const saved = { ...notes[0], id: 4, ...payload }
        rows.unshift(saved)
        return ok(saved, 201)
      }
      assert.equal(req.method, 'GET')
      if (assets.has(path)) {
        if (path.startsWith('/assets/GraphView-') && graphFailures > 0) {
          graphFailures--
          return res.writeHead(503).end()
        }
        const asset = assets.get(path)
        res.writeHead(200, { 'Content-Type': asset.contentType })
        return res.end(asset.body)
      }
      if (path === '/favicon.ico') return res.writeHead(204).end()
      if (path === '/api/ping') return ok({ status: 'Aether Core-Zero Online' })
      if (path === '/api/v1/capabilities') return ok({
        libraryId, epoch: '1', protocolVersion: 1,
        features: ['atom-create-v1', 'atom-version-v1', 'atom-delete-v1'],
      })
      if (path === '/api/v1/atoms/4' && creates.length) return ok(rows[0])
      if (path === '/api/v1/atoms' || path === '/api/v1/connections' || path === '/api/v1/atoms/4/connections') {
        const content = path.endsWith('atoms') ? rows : path.includes('/4/') ? [] : links
        assert.equal(url.searchParams.get('page'), '0')
        const size = Number(url.searchParams.get('size'))
        assert(size >= content.length && size <= 100)
        return ok({ content, page: 0, size, totalPages: content.length ? 1 : 0, totalElements: content.length })
      }
      throw new Error('Unexpected path ' + path)
    } catch (error) {
      errors.push(error.message)
      res.writeHead(400).end()
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  origin = 'http://127.0.0.1:' + server.address().port
  return { origin, requests, creates, close: () => {
    const closed = once(server, 'close')
    server.close()
    server.closeAllConnections()
    return closed
  } }
}

// Keep the first offline visit separate from an interrupted network fetch.
// Several engines remember a failed import until the document is destroyed.
async function testGraphRecovery(browser, assets, offline) {
  const context = await browser.newContext({ locale: 'zh-CN', viewport: { width: 390, height: 844 }, hasTouch: true })
  const draft = '河岸的黄昏 · 尚未提交'
  const errors = []
  const fixture = await serve(assets, errors, draft, offline ? 0 : 2)
  try {
    const page = await context.newPage()
    page.setDefaultTimeout(20000)
    page.on('pageerror', e => errors.push(e.message))
    page.on('crash', () => errors.push('Page crashed'))
    let navigations = 0
    const urls = []
    page.on('framenavigated', frame => { if (frame === page.mainFrame()) navigations++ })
    page.on('request', req => {
      const url = new URL(req.url())
      if (url.origin !== fixture.origin) errors.push('Unexpected origin')
      if (url.pathname.startsWith('/assets/GraphView-')) urls.push(url.href)
    })
    await page.goto(fixture.origin, { waitUntil: 'domcontentloaded' })
    await page.locator('.sync-toggle .dot.ok').waitFor()
    await page.locator('.atom-content').first().waitFor()
    const editor = page.locator('form.composer textarea')
    const retry = page.getByRole('alert').getByRole('button', { name: '重新加载' })
    const tab = i => page.getByRole('tab').nth(i).tap()
    await editor.fill(draft)
    if (offline) {
      await context.setOffline(true)
      await page.locator('.sync-toggle').filter({ hasText: '离线' }).waitFor()
    }
    await tab(2)
    await retry.waitFor()
    assert.equal(urls.length, offline ? 0 : 1)
    await tab(0)
    assert.equal(await editor.inputValue(), draft)
    await tab(2)
    await retry.waitFor()
    if (offline) {
      assert.equal(urls.length, 0)
      await context.setOffline(false)
      await page.locator('.sync-toggle .dot.ok').waitFor()
    }
    await retry.tap()
    await page.locator('.graph-canvas canvas').first().waitFor()
    await page.locator('.graph-search input').fill('离散')
    await page.locator('.graph-search-item').filter({ hasText: notes[2].contentText }).waitFor()
    assert.equal(new Set(urls).size, offline ? 1 : 3)
    assert.equal(urls.length, offline ? 1 : 3)
    assert.equal(new Set(urls.map(url => new URL(url).pathname)).size, 1)
    await tab(0)
    assert.equal(await editor.inputValue(), draft)
    await context.setOffline(true)
    await page.locator('.sync-toggle').filter({ hasText: '离线' }).waitFor()
    await tab(2)
    await page.locator('.graph-canvas canvas').first().waitFor()
    await tab(0)
    assert.equal(await editor.inputValue(), draft)
    assert.equal(urls.length, offline ? 1 : 3)
    assert.equal(navigations, 1)
    assert.equal(fixture.creates.length, 0)
    assert.deepEqual(errors, [])
    console.log('PASS graph recovery', offline ? 'first offline visit' : 'two failed downloads', 'draft intact, no navigation or writes')
  } finally {
    try { await context.close() } finally { await fixture.close() }
  }
}

async function testViewport(browser, assets, language, width, height) {
  const context = await browser.newContext({
    viewport: { width, height }, hasTouch: true, locale: language === 'zh' ? 'en-US' : 'zh-CN',
    serviceWorkers: 'block', reducedMotion: 'reduce',
  })
  const errors = []
  const draft = '尚未提交的草稿'
  let phase = 'navigation'
  let offlineRequests = null
  const fixture = await serve(assets, errors, draft)
  const shots = process.env.AETHER_TEST_SHOTS
  const reasons = {
    zh: ['手动建立连接', '内容语义相近，疑似相关'],
    en: ['Linked manually', 'Suggested based on similar content'],
  }
  try {
    const page = await context.newPage()
    await page.addInitScript(({ lang, origin }) => {
      if (location.origin === origin) localStorage.setItem('aether.settings.v1', JSON.stringify({ language: lang }))
    }, { lang: language, origin: fixture.origin })
    page.setDefaultTimeout(20000)
    page.on('pageerror', e => errors.push(e.message))
    page.on('console', message => {
      if (['warning', 'error'].includes(message.type())) errors.push(message.text().slice(0, 300))
    })
    page.on('crash', () => errors.push('Page crashed'))
    page.on('request', request => {
      const url = new URL(request.url())
      if (url.origin !== fixture.origin) errors.push('Unexpected origin ' + url.origin)
      if (offlineRequests) offlineRequests.push(request.method() + ' ' + url.pathname)
    })
    page.on('requestfailed', request => errors.push(
      [phase, request.method(), new URL(request.url()).pathname, request.failure()?.errorText].join(' ')))
    const response = await page.goto(fixture.origin, { waitUntil: 'domcontentloaded' })
    assert.equal(response.status(), 200)
    phase = 'application readiness'
    await page.locator('.status .dot.ok').first().waitFor()
    await page.locator('.sync-toggle .dot.ok').waitFor()
    await page.locator('.atom-content').first().waitFor()
    phase = 'layout and settings'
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
        together: icons.length === 3 && icons.every(icon => Math.abs(icons[0].top - icon.top) < 1),
        brandFits: rect(document.querySelector('.brand h1')).right <= icons[0].left,
        paths: [...document.querySelectorAll('.conn-path')].map(el => rect(el).width / rect(el.parentNode).width),
        overflow: document.documentElement.scrollWidth - innerWidth, small,
      }
    })
    const trace = JSON.stringify({ language, width, ...layout })
    assert.equal(layout.overflow, 0, trace)
    assert.equal(layout.controls, 5, trace)
    assert(layout.brandFits, trace)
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
    // Wait for the *online* note list to finish before testing a fresh offline
    // interaction. Switching the network mid-response can abort a prior GET.
    await page.waitForFunction(() => document.querySelectorAll('.atom-content').length === 3)
    phase = 'offline views'
    offlineRequests = []
    await context.setOffline(true)
    await page.waitForFunction(() => !navigator.onLine)
    await page.locator('.composer button[type="submit"]').tap()
    const pending = language === 'zh' ? '离线 · 1 条待同步' : 'Offline · 1 pending'
    await page.locator('.sync-toggle').filter({ hasText: pending }).waitFor()
    await page.locator('.header-signals > div .dot.bad').waitFor()
    assert.equal(await page.locator('form.composer textarea').inputValue(), '')
    await page.evaluate(() => window.scrollTo(0, 0))
    const offline = await page.evaluate(() => {
      const rect = el => el.getBoundingClientRect()
      const buttons = [...document.querySelectorAll('.topbar .icon-btn')].map(rect)
      const status = [...document.querySelectorAll('.header-signals > .status')].map(rect)
      return {
        header: rect(document.querySelector('.topbar')).height,
        firstRow: buttons.every(b => b.top < 20 && b.right <= innerWidth),
        separated: status[0].right <= status[1].left && status[1].right <= innerWidth,
        overflow: document.documentElement.scrollWidth - innerWidth,
      }
    })
    assert.equal(offline.overflow, 0)
    assert(offline.firstRow && offline.separated && offline.header <= 144, JSON.stringify(offline))
    if (shots && (width === 320 || width === 390)) {
      await page.screenshot({ path: join(shots, language + '-queued-' + width + '.png'), animations: 'disabled' })
    }
    await page.getByRole('tab').nth(1).tap()
    await page.locator('.conn-path').nth(1).waitFor()
    await page.getByRole('tab').first().tap()
    await page.locator('.atom-content').filter({ hasText: draft }).waitFor()
    await page.locator('.sync-toggle').tap()
    await page.locator('dialog.sync-dialog[open] [role="status"]').filter({ hasText: pending }).waitFor()
    await page.locator('dialog.sync-dialog .settings-head button').tap()
    await page.locator('dialog.sync-dialog').waitFor({ state: 'hidden' })
    await page.getByRole('tab').nth(2).tap()
    await page.locator('.graph-canvas canvas').first().waitFor()
    await page.locator('.graph-search input').fill('离散')
    await page.locator('.graph-search-item').filter({ hasText: notes[2].contentText }).waitFor()
    await page.getByRole('tab').first().tap()
    await page.locator('.atom-content').filter({ hasText: draft }).waitFor()
    phase = 'offline keyword and pending detail'
    const findLocal = async (query, expected) => {
      if (query === '矩阵') await page.keyboard.press('Control+k')
      else await page.getByRole('button', { name: language === 'zh' ? '搜索笔记与命令' : 'Search notes and commands', exact: true }).tap()
      const field = page.locator('.palette-input input')
      await field.waitFor()
      assert(await field.evaluate(el => el === document.activeElement))
      await field.fill(query)
      await page.locator('.palette [role="status"]').filter({ hasText: language === 'zh' ? '当前离线' : 'Offline.' }).waitFor()
      const item = page.locator('.palette-item').filter({ hasText: expected })
      await item.waitFor()
      assert.equal(await page.locator('.palette-item').count(), 1)
      const fit = await page.locator('dialog.palette[open]').evaluate(async dialog => {
        await Promise.all(dialog.getAnimations().map(animation => animation.finished))
        const bounds = dialog.getBoundingClientRect()
        const buttons = [...dialog.querySelectorAll('button')].map(b => b.getBoundingClientRect())
        return bounds.x >= 0 && bounds.right <= innerWidth && bounds.bottom <= innerHeight &&
          dialog.scrollWidth <= dialog.clientWidth + 1 && buttons.every(b => b.width >= 43.9 && b.height >= 43.9)
      })
      assert(fit, 'palette controls do not fit')
      if (shots && width === 320 && query === '草稿') {
        await page.screenshot({ path: join(shots, language + '-local-search.png'), animations: 'disabled' })
      }
      await item.tap()
      await page.locator('.selected-atom').waitFor()
      await page.waitForFunction(() => document.querySelectorAll('.atom-content').length === 1)
      await page.locator('.atom-content').filter({ hasText: expected }).waitFor()
    }
    await findLocal('矩阵', notes[0].contentText)
    await page.locator('.conn-list .conn-path').filter({ hasText: notes[1].contentText }).waitFor()
    await page.locator('.selected-atom').tap()
    await findLocal('草稿', draft)
    assert(await page.locator('.atom-body').isDisabled())
    assert.equal(await page.locator('.conn-list').count(), 0)
    const offlineCount = offlineRequests.length
    assert.deepEqual(offlineRequests, [])
    assert.equal(fixture.creates.length, 0)
    phase = 'reconnect and resolve selection'
    offlineRequests = null
    await context.setOffline(false)
    await page.locator('.sync-toggle .dot.ok').waitFor()
    await page.locator('.selected-atom').filter({ hasText: '#4' }).waitFor()
    await page.locator('.conn-list .empty').waitFor()
    await page.waitForFunction(() => !document.querySelector('.atom-body:disabled'))
    assert.equal(await page.locator('.atom-content').innerText(), draft)
    await page.locator('.selected-atom').tap()
    await page.waitForFunction(() => document.querySelectorAll('.atom-content').length === 4)
    assert.equal(await page.locator('.atom-content').filter({ hasText: draft }).count(), 1)
    assert.equal(fixture.creates.length, 1)
    console.log('PASS queued note', JSON.stringify({ language, width, ...offline, offlineRequests: offlineCount, creates: fixture.creates.length }))

    assert.deepEqual(errors, [])
    console.log('PASS narrow viewport', trace)
  } catch (error) {
    console.error('Failed viewport', language, width, height, phase, errors, fixture.requests.slice(-12), offlineRequests)
    throw error
  } finally {
    try { await context.close() } finally { await fixture.close() }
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
    headless: true, slowMo: Number(process.env.AETHER_TEST_SLOW_MO || 0),
    ...(type === chromium ? { executablePath: process.env.CHROME_BIN, args: [
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', '--no-proxy-server',
      '--disable-background-networking', '--disable-extensions', '--disable-sync', '--disable-component-update',
      '--disable-crashpad-for-testing', '--disable-crash-reporter', '--noerrdialogs', '--disable-gpu',
    ] } : {}),
  })
  try {
    console.log('Browser', type.name(), browser.version())
    await testGraphRecovery(browser, assets, true)
    await testGraphRecovery(browser, assets, false)
    for (const [w, h] of [[320, 568], [360, 740], [390, 844], [412, 860], [768, 1024], [844, 390]]) {
      for (const lang of ['zh', 'en']) await testViewport(browser, assets, lang, w, h)
    }
  } finally {
    await browser.close()
  }
}

main().catch(error => { console.error(error); process.exitCode = 1 })
