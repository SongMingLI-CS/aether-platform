// Exercise the packaged Electron program itself. No access to a personal library.
const { _electron: electron } = require('playwright-core')
const { createServer } = require('node:http')
const { once } = require('node:events')
const { resolve, join } = require('node:path')
const { readFile, writeFile, mkdtemp, mkdir } = require('node:fs/promises')
const { tmpdir } = require('node:os')
const strict = require('node:assert/strict')

async function outbox(page) {
  return page.evaluate(async () => {
    const db = await new Promise((done, fail) => {
      const open = indexedDB.open('aether-local')
      open.onsuccess = () => done(open.result)
      open.onerror = () => fail(open.error)
    })
    try {
      return await new Promise((done, fail) => {
        const request = db.transaction('outbox').objectStore('outbox').getAll()
        request.onsuccess = () => done(request.result)
        request.onerror = () => fail(request.error)
      })
    } finally { db.close() }
  })
}

async function checkWindowSizes(app, page) {
  const saved = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getSize())
  const change = async (width, height) => {
    await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setSize(...size), [width, height])
    await page.evaluate(async () => {
      await document.fonts.ready
      for (let i = 0; i < 5; i++) await new Promise(requestAnimationFrame)
    })
  }
  try {
    for (const [width, height] of [[760, 560], [900, 600], [901, 620], [1024, 680], [1100, 760]]) {
      await change(width, height)
      const layout = await page.evaluate(() => {
        const buttons = [...document.querySelectorAll('.window-controls .wc')]
        const bounds = [...document.querySelectorAll('.brand, .header-signals .status, .topbar button:not(.sync-toggle)')]
          .map(element => element.getBoundingClientRect()).filter(b => b.width).sort((a, b) => a.left - b.left)
        const usable = buttons.every(b => {
          const box = b.getBoundingClientRect()
          const top = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)
          return box.width >= 34 && box.height >= 30 && top && b.contains(top)
        })
        return { width: innerWidth, controls: buttons.length, usable,
          overflow: document.documentElement.scrollWidth - innerWidth,
          aligned: bounds.every((b, i) => b.left >= -0.5 && b.right <= innerWidth + .5 &&
            (!i || bounds[i - 1].right <= b.left + .5)) }
      })
      strict(layout.controls === 3 && layout.usable && layout.overflow <= 1 && layout.aligned, JSON.stringify(layout))
      console.log('PASS desktop title bar', width, layout.width, layout.controls)
    }
  } finally { await change(...saved) }
}

async function verify(file, phase, root, hosted, origin) {
  const local = { ...process.env, AETHER_BACKEND_URL: origin }
  for (const key of ['VITE_DEV_SERVER_URL', 'ELECTRON_RUN_AS_NODE', 'NODE_OPTIONS']) delete local[key]
  const args = ['--disable-background-networking', '--disable-component-update', '--disable-sync', '--no-first-run',
    '--window-position=-2500,-2000', '--lang=zh-CN']
  if (!hosted) {
    const home = join(root, 'home')
    await mkdir(home, {recursive:true})
    Object.assign(local, { APPDATA: home, LOCALAPPDATA: home, USERPROFILE: home, HOME: home, TEMP: root, TMP: root })
    args.push('--user-data-dir=' + join(home, 'profile'))
  }
  const app = await electron.launch({executablePath: file, args, env: local, timeout: 60000})
  try {
    const page = await app.firstWindow({timeout: 40000})
    const errors = []
    page.on('pageerror', e => errors.push(e.message))
    const box = page.locator('form.composer textarea').first()
    await box.waitFor({timeout:30000})
    strict(page.url().startsWith('file:'))
    const version = await app.evaluate(({app}) => app.getVersion())
    const profile = await app.evaluate(({app}) => app.getPath('userData'))
    if (hosted) strict.equal(version, phase === 'upgrade' ? '0.1.0' : '0.0.9')
    strict.equal(await page.evaluate(() => window.aether?.platform), 'win32')
    const saved = join(root, 'witness.json')
    async function checkNote(text) {
      // With no confirmed library a note stays in the sync dialog. Display it
      // through the real controls and compare the complete, selectable text.
      await page.locator('button.sync-toggle').click()
      const panel = page.locator('dialog[open]')
      await panel.waitFor()
      const copy = panel.locator('textarea[readonly]').filter({hasText:text}).first()
      await copy.waitFor({timeout:15000})
      strict.equal(await copy.inputValue(), text)
      await page.keyboard.press('Escape')
      await panel.waitFor({state:'hidden'})
    }
    await page.waitForFunction(() => indexedDB.databases().then(xs=>xs.some(db=>db.name==='aether-local' && db.version===2)))
    const initial = await outbox(page)
    if (phase === 'install') {
      strict.equal(initial.length, 0)
      await page.locator('header button[aria-label*="模式"], header button[aria-label*="theme" i], header button[aria-label*="mode" i]').first().click()
      await page.waitForFunction(() => ['light','dark'].includes(JSON.parse(localStorage.getItem('aether.settings.v1'))?.themeMode))
    } else {
      const prev = JSON.parse(await readFile(saved, 'utf8'))
      strict.equal(profile, prev.profile)
      strict.deepEqual(initial, prev.rows)
      strict.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('aether.settings.v1'))?.themeMode), prev.theme)
      for (const row of initial) await checkNote(row.payload.contentText)
    }
    if (phase === 'upgrade') {
      await checkWindowSizes(app, page)
      // The lazy graph module must survive packaging. Never capture the live
      // canvas with a document transition, even on clients supporting the API.
      await page.evaluate(() => {
        window.__graphTransitions = 0
        const original = document.startViewTransition?.bind(document)
        if (original) document.startViewTransition = (...args) => {
          window.__graphTransitions++
          return original(...args)
        }
      })
      const draft = '切换页面前的未提交草稿'
      await box.fill(draft)
      // This backend always returns 503. Pending notes without a verified library
      // stay in Sync details and must never appear as searchable catalogue hits.
      await page.locator('.open-palette').click()
      const palette = page.locator('dialog.palette[open]')
      const query = palette.locator('input')
      await query.waitFor({timeout: 15000})
      strict(await query.evaluate(el => el === document.activeElement))
      await query.fill('待同步的合成笔记')
      await palette.getByRole('status').filter({hasText: /查询失败|Search failed/}).waitFor({timeout: 15000})
      strict.equal(await palette.locator('.palette-item').count(), 0)
      await page.keyboard.press('Escape')
      await palette.waitFor({state: 'hidden'})
      strict.equal(await box.inputValue(), draft)
      strict.deepEqual(await outbox(page), initial)
      console.log('PASS packaged search withheld unbound notes and preserved the editor')
      const tabs = page.getByRole('tab')
      await tabs.nth(2).click()
      await page.locator('.graph-view').waitFor()
      await tabs.nth(1).click()
      await page.getByRole('tabpanel').getByRole('combobox', { name: /全部状态|All statuses/i }).waitFor()
      strict.equal(await tabs.nth(1).getAttribute('aria-selected'), 'true')
      await tabs.first().click()
      await box.waitFor()
      strict.equal(await box.inputValue(), draft)
      strict.equal(await page.evaluate(() => window.__graphTransitions), 0)
      strict.deepEqual(await outbox(page), initial)
      console.log('ACCEPT graph navigation preserved the draft and pending operations')
    }
    if (phase !== 'rollback') {
      const text = '待同步的合成笔记 · ' + phase
      await box.fill(text)
      await page.locator('form.composer button[type=submit]').click()
      await page.waitForFunction(() => document.querySelector('form.composer textarea')?.value === '')
      await checkNote(text)
      const rows = await outbox(page)
      strict.equal(rows.length, initial.length + 1)
      strict.deepEqual(rows.slice(0,-1), initial)
      const added = rows.at(-1)
      strict.equal(added.kind, 'CREATE_ATOM')
      strict.equal(added.payload.contentText, text)
      strict.equal(added.state, 'unbound')
      strict.equal(added.library, null)
      strict.match(added.operationId, /^[\da-f-]{36}$/i)
      strict.equal(new Set(rows.map(r => r.operationId)).size, rows.length)
      const theme = await page.evaluate(() => JSON.parse(localStorage.getItem('aether.settings.v1')).themeMode)
      await writeFile(saved, JSON.stringify({profile, rows, theme}))
    } else strict.equal(initial.length, 2)
    strict.deepEqual(errors, [])
    console.log('ACCEPT desktop', phase, 'version', version, 'pending', (await outbox(page)).length, 'settings and operation identifiers verified')
  } finally { await app.close() }
}

async function main() {
  const [, , path, mode] = process.argv
  const file = resolve(path)
  const hosted = mode !== 'portable'
  if (hosted) {
    strict.equal(process.env.GITHUB_ACTIONS, 'true')
    strict.equal(process.env.AETHER_RUNNER_ORIGIN, 'github-hosted')
    strict(['install','upgrade','rollback'].includes(mode))
  }
  const root = hosted ? process.env.RUNNER_TEMP : await mkdtemp(join(tmpdir(), 'aether-offline-'))
  const writes = []
  const server = createServer((req,res) => {
    if (req.method !== 'GET') writes.push(req.method)
    res.writeHead(503, {'Content-Type':'application/json'}).end('{}')
  })
  server.listen(0, '127.0.0.1')
  await once(server,'listening')
  try {
    const origin = 'http://127.0.0.1:' + server.address().port
    for (const phase of hosted ? [mode] : ['install','upgrade','rollback']) await verify(file, phase, root, hosted, origin)
    strict.deepEqual(writes, [])
  } finally {
    server.close()
    server.closeAllConnections()
  }
}
main().catch(e => { console.error(e); process.exitCode = 1 })
