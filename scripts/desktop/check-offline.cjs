// Use actual HTTP, the production bundles and browser storage. No route interception:
// a stopped origin must not be mistaken for a successful offline navigation.
const { readFile, readdir } = require('node:fs/promises')
const { join } = require('node:path')
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const { serve, launch } = require('./check-web.cjs')

async function files(dir) {
  const assets = new Map()
  const add = async file => {
    const type = file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : 'text/html'
    assets.set('/offline/' + file, { contentType: type + '; charset=utf-8', body: await readFile(join(dir, file)) })
  }
  for (const file of await readdir(dir)) if (/\.(html|js|css)$/.test(file)) await add(file)
  for (const file of await readdir(join(dir, 'assets'))) await add('assets/' + file)
  assets.set('/offline/', assets.get('/offline/index.html'))
  return assets
}

// Inspect only the opt-in entry's private static file store. The regular
// aether-local database is checked separately for pending and confirmed notes.
async function offlineFiles(page, corrupt = false) {
  return page.evaluate(corrupt => new Promise((resolve, reject) => {
    const req = indexedDB.open('aether-offline:' + new URL('./', location.href).href)
    req.onupgradeneeded = () => req.transaction.abort()
    req.onerror = () => req.error.name === 'AbortError' ? resolve([]) : reject(req.error)
    req.onsuccess = () => {
      const db = req.result
      const tx = db.transaction('releases', corrupt ? 'readwrite' : 'readonly')
      const store = tx.objectStore('releases')
      const rows = store.getAll()
      const keys = store.getAllKeys()
      tx.onabort = () => { db.close(); reject(tx.error) }
      keys.onsuccess = () => {
        if (corrupt) {
          const release = rows.result[0]
          release['app.html'].body = new ArrayBuffer(3)
          store.put(release, keys.result[0])
        }
      }
      tx.oncomplete = () => {
        db.close()
        resolve(rows.result.map(row => Object.keys(row).map(k => '/offline/' + k).sort()))
      }
    }
  }), corrupt)
}

async function run(browser, assets, emulateOffline) {
  const context = await browser.newContext({ locale: 'zh-CN', viewport: { width: 390, height: 844 }, hasTouch: true })
  context.setDefaultTimeout(15000)
  const draft = '雨后桥面的反光 · 离线拟稿'
  const errors = []
  const site = await serve(assets, errors, draft)
  const entry = site.origin + '/offline/'
  const app = entry + 'app.html'
  let offline = false
  let stage = 'opt-in'
  context.on('page', page => page.on('pageerror', error => errors.push(error.message)))
  context.on('request', req => {
    const u = new URL(req.url())
    if (u.origin !== site.origin || (offline && u.pathname.startsWith('/api/'))) errors.push(req.method() + ' ' + u.pathname)
  })
  const open = async url => {
    const page = await context.newPage()
    const response = await page.goto(url, { waitUntil: 'domcontentloaded' })
    assert.equal(response?.status(), 200, 'could not reopen ' + new URL(url).pathname)
    if (stage !== 'opt-in') assert(response.fromServiceWorker(), 'must load from the installed worker')
    return page
  }
  const match = (p, text) => p.locator('.atom-content').filter({ hasText: text })
  try {
    let page = await open(entry)
    assert.equal(await page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length), 0)
    await page.locator('#enable').tap()
    await page.locator('#ready:visible').waitFor()
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
    await page.locator('#open').tap()
    await page.waitForURL(app)
    stage = 'initial sync'
    await page.locator('.sync-toggle .dot.ok').waitFor()
    await match(page, '离散数学与图论').waitFor()
    if (emulateOffline) await context.setOffline(true)
    await site.close()
    offline = emulateOffline
    await page.close()
    stage = 'cold open and graph'
    page = await open(app)
    await match(page, '离散数学与图论').waitFor()
    await page.getByRole('tab').nth(2).tap()
    await page.locator('.graph-canvas canvas').first().waitFor()
    await page.locator('.graph-search input').fill('矩阵')
    await page.locator('.graph-search-item').filter({ hasText: '矩阵求和' }).waitFor()
    await page.getByRole('tab').first().tap()
    stage = 'offline save'
    await page.locator('form.composer textarea').fill(draft)
    await page.locator('.composer button[type="submit"]').tap()
    await page.locator('.sync-toggle').filter({ hasText: '1 条待同步' }).waitFor()
    await match(page, draft).waitFor()
    await page.close()
    stage = 'reopen pending note'
    page = await open(entry)
    await page.locator('#ready:visible').waitFor()
    await page.locator('#open').tap()
    await match(page, draft).waitFor()
    await page.keyboard.press('Control+k')
    await page.locator('.palette-input input').fill('雨后')
    await page.locator('.palette-item').filter({ hasText: draft }).tap()
    await page.locator('.selected-atom').waitFor()
    assert.equal(site.creates.length, 0)
    offline = false
    stage = 'reconcile on reconnect'
    await site.reopen()
    if (emulateOffline) {
      await context.setOffline(false)
    } else {
      // A server can return while the device stays online. Retry from the UI.
      await page.locator('.sync-toggle').tap()
      await page.locator('.sync-dialog .primary').first().tap()
      await page.locator('.sync-dialog .settings-head button').tap()
    }
    await page.locator('.sync-toggle .dot.ok').waitFor()
    await page.locator('.selected-atom').filter({ hasText: '#4' }).waitFor()
    await page.locator('.selected-atom').tap()
    await page.waitForFunction(() => document.querySelectorAll('.atom-content').length === 4)
    assert.equal(await match(page, draft).count(), 1)
    assert.equal(site.creates.length, 1)
    assert.deepEqual(errors, [])
    console.log('PASS offline reopen, first graph, local search, one draft delivered once')
    stage = 'static file boundary'
    const entries = await offlineFiles(page)
    const expected = [...assets.keys()].filter(k => k !== '/offline/' && k !== '/offline/sw.js').sort()
    assert.deepEqual(entries, [expected])
    assert.deepEqual(await page.evaluate(() => caches.keys()), [])
    assert.equal(await page.evaluate(async () => !!(await navigator.serviceWorker.getRegistration('/'))), false)
    await page.goto(entry)
    await page.locator('#ready:visible').waitFor()
    await page.locator('#remove').tap()
    await page.locator('#enable:enabled').waitFor()
    assert.deepEqual(await offlineFiles(page), [])
    assert.equal(await page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length), 0)
    const retained = await page.evaluate(async () => new Promise((resolve, reject) => {
      const open = indexedDB.open('aether-local')
      open.onerror = () => reject(open.error)
      open.onsuccess = () => {
        const db = open.result
        const request = db.transaction('atoms').objectStore('atoms').get(4)
        request.onsuccess = () => { db.close(); resolve(request.result?.contentText) }
      }
    }))
    assert.equal(retained, draft)
    console.log('PASS exact static files only, no root scope, removing offline files kept IndexedDB')
  } catch (error) {
    console.error('Failed stage', stage, site.requests.slice(-10), errors)
    throw error
  } finally {
    try { await context.close() } finally { await site.close() }
  }
}

async function broken(browser, assets) {
  // Do not accept a proxy's HTTP 200 fallback, a private response, or an
  // incomplete release. A later attempt using the original files must work.
  const graph = [...assets.keys()].find(k => k.startsWith('/offline/assets/GraphView-'))
  const clean = assets.get(graph)
  const errors = []
  const context = await browser.newContext({ locale: 'zh-CN', viewport: { width: 320, height: 568 } })
  const site = await serve(assets, errors, 'unused')
  try {
    const page = await context.newPage()
    page.setDefaultTimeout(16000)
    page.on('pageerror', e => errors.push(e.message))
    await page.goto(site.origin + '/offline/')
    const enable = page.locator('#enable:enabled')
    for (const problem of [
      { status: 503 }, { body: Buffer.from('/* incomplete release */') },
      { headers: { 'Cache-Control': 'private, no-store' } },
    ]) {
      assets.set(graph, { ...clean, ...problem })
      await enable.click()
      await page.locator('#state').filter({ hasText: '未能确认' }).waitFor()
      assert.equal(await page.locator('#ready').isVisible(), false)
      assert.deepEqual(await offlineFiles(page), [])
      await enable.waitFor()
    }
    assets.set(graph, clean)
    await enable.click()
    await page.locator('#ready:visible').waitFor()
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
    assert.equal(site.requests.filter(u => u === 'GET ' + graph).length, 4)
    await page.reload()
    await page.locator('#ready:visible').waitFor()
    assert.equal(await page.evaluate(() => !!navigator.serviceWorker.controller), true)
    const app = assets.get('/offline/app.html')
    for (const status of [401, 403, 503]) {
      assets.set('/offline/app.html', { ...app, status, body: Buffer.from('Unavailable') })
      assert.equal(await page.evaluate(async () => (await fetch('./app.html')).status), status)
    }
    assets.set('/offline/app.html', app)
    await page.evaluate(() => caches.open('other-app').then(() => true))
    await offlineFiles(page, true)
    await page.reload()
    await page.locator('#state').filter({ hasText: '不完整' }).waitFor()
    assert.equal(await page.locator('#open').isVisible(), false)
    await page.locator('#remove').click()
    await enable.waitFor()
    assert.deepEqual(await page.evaluate(() => caches.keys()), ['other-app'])
    assert.deepEqual(await offlineFiles(page), [])
    assert.deepEqual(errors, [])
    console.log('PASS rejected incomplete or private assets, recovered, preserved HTTP errors and unrelated caches')
  } finally {
    assets.set(graph, clean)
    try { await context.close() } finally { await site.close() }
  }
}


// Roll out a new worker while two pages are open. Both bundles must be complete
// until the old pages leave, and a rejected update must keep the current release.
async function upgrade(browser, original) {
  const assets = new Map(original)
  const errors = []
  const context = await browser.newContext({ locale: 'en-US', viewport: { width: 320, height: 640 } })
  context.setDefaultTimeout(20000)
  context.on('page', p => p.on('pageerror', e => errors.push(e.message)))
  const site = await serve(assets, errors, 'unused')
  const entry = site.origin + '/offline/'
  const worker = '/offline/sw.js'
  const address = '/offline/app.html'
  const checksum = body => createHash('sha256').update(body).digest('hex')
  const originalWorker = assets.get(worker).body.toString()
  const config = originalWorker.match(/^const manifest = (.*)\nconst version = "[\da-f]+"\n([\s\S]+)$/)
  assert(config)
  const manifest = JSON.parse(config[1])
  const versionKeys = p => p.evaluate(() => new Promise((resolve, reject) => {
    const request = indexedDB.open('aether-offline:' + new URL('./', location.href).href)
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      const db = request.result
      const tx = db.transaction('releases')
      const keys = tx.objectStore('releases').getAllKeys()
      tx.oncomplete = () => { db.close(); resolve(keys.result) }
      tx.onabort = () => { db.close(); reject(tx.error) }
    }
  }))
  try {
    const page = await context.newPage()
    await page.addInitScript(() => localStorage.setItem('aether.settings.v1',
      JSON.stringify({ language: 'en', themeMode: 'dark' })))
    await page.goto(entry)
    await page.getByRole('button', { name: 'Enable offline access' }).click()
    await page.locator('#ready:visible').waitFor()
    assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark')
    assert.equal(await page.locator('html').getAttribute('lang'), 'en')
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    const previous = await versionKeys(page)
    assert.equal(previous.length, 1)
    const writing = await context.newPage()
    await writing.goto(entry + 'app.html')
    await writing.locator('.sync-toggle .dot.ok').waitFor()
    const draft = 'Keep this open while updating'
    const editor = writing.locator('form.composer textarea')
    await editor.fill(draft)
    const nextApp = Buffer.concat([assets.get(address).body, Buffer.from('\n<!-- release two -->')])
    manifest['app.html'] = checksum(nextApp)
    const header = JSON.stringify(manifest)
    const next = checksum(header + config[2])
    const body = Buffer.from('const manifest = ' + header + '\nconst version = "' + next + '"\n' + config[2])
    assets.set(worker, { ...assets.get(worker), body })
    // First publish only the new worker. The old HTML cannot pass its integrity check.
    await page.evaluate(async () => {
      const reg = await navigator.serviceWorker.getRegistration()
      reg.addEventListener('updatefound', () => {
        const job = reg.installing
        const done = () => {
          window.updateState = job.state
        }
        job.addEventListener('statechange', done)
        done()
      }, { once: true })
      await reg.update()
    })
    await page.waitForFunction(() => window.updateState === 'redundant')
    assert.deepEqual(await versionKeys(page), previous)
    assert.equal(await editor.inputValue(), draft)
    assets.set(address, { ...assets.get(address), body: nextApp })
    await page.evaluate(async () => { await (await navigator.serviceWorker.getRegistration()).update() })
    await page.waitForFunction(async () => !!(await navigator.serviceWorker.getRegistration())?.waiting)
    await page.reload()
    await page.locator('#state').filter({ hasText: 'Update downloaded' }).waitFor()
    assert.deepEqual(await versionKeys(page), [...previous, next].sort())
    // While the upgrade waits, even a new tab must get the active app shell.
    const stillCurrent = await context.newPage()
    const activeApp = await stillCurrent.goto(entry + 'app.html')
    assert.equal(await activeApp.text().then(text => text.includes('release two')), false)
    await stillCurrent.close()
    assert.equal(await editor.inputValue(), draft)
    assert.equal(site.creates.length, 0)
    // Observe activation from outside the scope, without forcing a takeover.
    assets.set('/index.html', { contentType: 'text/html', body: Buffer.from('<title>Observer</title>') })
    const observer = await context.newPage()
    await observer.goto(site.origin + '/index.html')
    await observer.evaluate(async () => {
      const reg = await navigator.serviceWorker.getRegistration('/offline/')
      const pending = reg.waiting
      window.activation = new Promise(resolve => {
        const check = () => {
          if (pending.state === 'activated' || pending.state === 'redundant') resolve(pending.state)
        }
        pending.addEventListener('statechange', check)
        check()
      })
    })
    await writing.close()
    await page.close()
    await observer.waitForFunction(async () => (await window.activation) === 'activated')
    await site.close()
    const fresh = await context.newPage()
    const loaded = await fresh.goto(entry + 'app.html')
    assert.equal(loaded.fromServiceWorker(), true)
    await fresh.locator('form.composer textarea').waitFor()
    assert(await fresh.evaluate(() => document.createTreeWalker(document, NodeFilter.SHOW_COMMENT)
      .nextNode()?.textContent.includes('release two')))
    assert.deepEqual(await versionKeys(fresh), [next])
    assert.deepEqual(errors, [])
    console.log('PASS English setup, rejected mixed release, draft preserved, new release active offline')
  } finally {
    try { await context.close() } finally { await site.close() }
  }
}

async function unavailable(browser, assets) {
  const errors = []
  const site = await serve(assets, errors, 'unused')
  const context = await browser.newContext()
  try {
    const page = await context.newPage()
    page.setDefaultTimeout(9000)
    await page.addInitScript(() => {
      Object.defineProperty(window, 'indexedDB', { get() { throw new DOMException('Storage denied', 'SecurityError') } })
    })
    await page.goto(site.origin + '/offline/')
    await page.locator('#state').filter({ hasText: '未能确认' }).waitFor()
    assert.equal(await page.locator('#open').isVisible(), false)
    assert.equal(await page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length), 0)
    assert.deepEqual(errors, [])
    console.log('PASS storage denied, no registration or misleading launch')
  } finally {
    try { await context.close() } finally { await site.close() }
  }
}

async function main() {
  const assets = await files(join(__dirname, '../../frontend/dist-offline/offline'))
  const browser = await launch()
  try {
    console.log('Browser', browser.browserType().name(), browser.version())
    const emulateOffline = !process.argv.includes('--origin-down-only')
    console.log('Stopped HTTP server, browser offline emulation:', emulateOffline)
    await run(browser, assets, emulateOffline)
    await broken(browser, assets)
    if (!emulateOffline) {
      await unavailable(browser, assets)
      await upgrade(browser, assets)
    }
  } finally { await browser.close() }
}

main().catch(error => { console.error(error); process.exitCode = 1 })
