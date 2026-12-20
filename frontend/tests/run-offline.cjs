// Node 22.13+ and a preinstalled Chromium. Uses an ephemeral loopback origin and
// a temporary browser profile. No Vite proxy, API server or user storage.
const { spawn } = require('node:child_process')
const { once } = require('node:events')
const { mkdtemp, readFile, rm } = require('node:fs/promises')
const { createServer } = require('node:http')
const { stripTypeScriptTypes } = require('node:module')
const { tmpdir } = require('node:os')
const { join } = require('node:path')

const chrome = process.env.CHROME_BIN || (process.platform === 'win32'
  ? join(process.env.ProgramFiles, 'Google/Chrome/Application/chrome.exe')
  : process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : 'google-chrome')

async function main() {
  const files = new Map()
  const harness = await readFile(join(__dirname, 'offline.html'), 'utf8')
  files.set('/tests/offline.html', harness.replace('</script>', `
    await fetch('/result', { method: 'POST', body: JSON.stringify({
      status: output.dataset.status, lines: output.textContent.split('\\n'),
    }) })
  </script>`))
  files.set('/tests/offline.mjs', await readFile(join(__dirname, 'offline.mjs'), 'utf8'))
  for (const name of ['api', 'sync', 'transport', 'localdb', 'types']) {
    const source = await readFile(join(__dirname, '../src', name + '.ts'), 'utf8')
    // Normalize relative specifiers so the fixture and application share one module instance.
    files.set('/src/' + name + '.ts', stripTypeScriptTypes(source).replace(/(['"])(\.\/[a-zA-Z0-9_-]+)\1/g, '$1$2.ts$1'))
  }

  const profile = await mkdtemp(join(tmpdir(), 'aether-browser-'))
  let timer, browser
  const { promise, resolve, reject } = Promise.withResolvers()
  const server = createServer(async (req, res) => {
    if (req.method === 'POST' && req.url === '/result' && req.headers.origin === origin) {
      try {
        let body = ''
        for await (const part of req) {
          body += part
          if (body.length > 65536) throw new Error('Invalid browser report size')
        }
        const report = JSON.parse(body)
        res.writeHead(204).end()
        resolve(report)
      } catch (error) { res.writeHead(400).end(); reject(error) }
      return
    }
    if (req.method !== 'GET' || !files.has(req.url)) { res.writeHead(404).end(); return }
    res.setHeader('Content-Type', (req.url.endsWith('.html') ? 'text/html' : 'text/javascript') + '; charset=utf-8')
    res.setHeader('Cache-Control', 'no-store')
    res.end(files.get(req.url))
  })
  let origin
  try {
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    origin = 'http://127.0.0.1:' + server.address().port
    timer = setTimeout(() => reject(new Error('Browser regression timed out')), 90000)
    browser = spawn(chrome, [
      '--headless', '--no-first-run', '--no-default-browser-check', '--disable-background-networking',
      '--disable-sync', '--disable-component-update', '--disable-extensions',
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', '--no-proxy-server',
      '--user-data-dir=' + profile, origin + '/tests/offline.html',
    ], { stdio: 'ignore', windowsHide: true })
    browser.once('error', reject)
    browser.once('exit', () => reject(new Error('Browser exited before reporting results')))
    const report = await promise
    if (!Array.isArray(report.lines) || !report.lines.length) throw new Error('Missing test results')
    for (const line of report.lines) console.log(line)
    if (report.status !== 'pass' || report.lines.some(line => !line.startsWith('PASS ')))
      throw new Error('Offline regression failed')
    console.log('Passed', report.lines.length, 'offline browser tests')
  } finally {
    clearTimeout(timer)
    server.close()
    server.closeAllConnections()
    if (browser?.pid && browser.exitCode === null && browser.signalCode === null) {
      const closed = once(browser, 'close')
      browser.kill()
      await closed
    }
    await rm(profile, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 })
  }
}

main().catch(error => { console.error(error.message); process.exitCode = 1 })
