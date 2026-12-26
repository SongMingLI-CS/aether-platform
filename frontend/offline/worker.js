// build.mjs supplies manifest (relative path -> digest) and version.
// Keep these public files separate from notes, outbox, and other applications.
const scope = self.registration.scope
const database = 'aether-offline:' + scope
const files = new Map(Object.keys(manifest).map(path => [new URL(path, scope).href, path]))
const policyHeaders = ['Content-Security-Policy', 'Referrer-Policy', 'Permissions-Policy',
  'Cross-Origin-Embedder-Policy', 'Cross-Origin-Opener-Policy', 'Cross-Origin-Resource-Policy']

function transaction(mode, work) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(database, 1)
    open.onupgradeneeded = () => open.result.createObjectStore('releases')
    open.onerror = () => reject(open.error)
    open.onsuccess = () => {
      const db = open.result
      try {
        const tx = db.transaction('releases', mode)
        tx.onabort = () => { db.close(); reject(tx.error) }
        const result = work(tx.objectStore('releases'))
        tx.oncomplete = () => { db.close(); resolve(result?.result) }
      } catch (error) {
        db.close()
        reject(error)
      }
    }
  })
}

const current = () => transaction('readonly', store => store.get(version))
const mime = path => path.endsWith('.html') ? 'text/html' : path.endsWith('.css') ? 'text/css' : 'text/javascript'

async function intact(path, file) {
  if (!(file?.body instanceof ArrayBuffer) || !file.body.byteLength) return false
  const sum = await crypto.subtle.digest('SHA-256', file.body)
  const hex = Array.from(new Uint8Array(sum), byte => byte.toString(16).padStart(2, '0')).join('')
  return hex === manifest[path]
}

function publicAsset(response, path) {
  const policy = response.headers.get('Cache-Control') || ''
  const type = response.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase()
  const validType = type === mime(path) || (path.endsWith('.js') && type === 'application/javascript')
  return response.status === 200 && !response.redirected && validType && !/\b(?:private|no-store)\b/i.test(policy)
}

async function verified(url, path) {
  const response = await fetch(url, { cache: 'no-store', redirect: 'error', credentials: 'omit' })
  if (!publicAsset(response, path)) {
    throw new Error('Offline file unavailable: ' + path)
  }
  const headers = {}
  for (const key of policyHeaders) if (response.headers.has(key)) headers[key] = response.headers.get(key)
  const file = { body: await response.arrayBuffer(), headers }
  if (!await intact(path, file)) throw new Error('Inconsistent offline build: ' + path)
  return [path, file]
}

async function prepare() {
  if (!scope.endsWith('/offline/') || scope !== new URL('./', self.location.href).href) {
    throw new Error('Unexpected offline scope')
  }
  // Validate the entire release, including an unopened graph, before a single atomic write.
  const assets = await Promise.all([...files].map(([url, path]) => verified(url, path)))
  await transaction('readwrite', store => store.put(Object.fromEntries(assets), version))
}

self.addEventListener('install', event => event.waitUntil(prepare()))

// Never force a reload. Open tabs finish using their existing release first.
self.addEventListener('activate', event => event.waitUntil((async () => {
  await transaction('readwrite', store => {
    const keys = store.getAllKeys()
    keys.onsuccess = () => {
      for (const key of keys.result) if (key !== version) store.delete(key)
    }
  })
  await self.clients.claim()
})()))

self.addEventListener('message', event => {
  if (event.data !== 'check-offline' || !event.ports[0]) return
  event.waitUntil((async () => {
    let ready = false
    try {
      const release = await current()
      const present = await Promise.all([...files.values()].map(path => intact(path, release?.[path])))
      ready = present.every(Boolean)
    } catch { /* missing storage or permission */ }
    event.ports[0].postMessage(ready)
  })())
})

async function fallback(path) {
  const file = (await current())?.[path]
  if (!await intact(path, file)) return Response.error()
  const headers = new Headers({
    'Content-Type': mime(path) + '; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  })
  for (const key of policyHeaders) if (file.headers[key]) headers.set(key, file.headers[key])
  return new Response(file.body, { headers })
}

self.addEventListener('fetch', event => {
  const request = event.request
  if (request.method !== 'GET' || request.headers.has('Range')) return
  const path = files.get(request.url === scope ? scope + 'index.html' : request.url)
  if (!path) return
  // Never intercept API requests, cache runtime responses, or replace an HTTP
  // rejection (including an expired session) with an offline success.
  event.respondWith((async () => {
    if (navigator.onLine === false) return fallback(path)
    let response
    try { response = await fetch(request) } catch { return fallback(path) }
    if (!publicAsset(response, path)) return response
    // Another tab can be writing while a new release waits. Do not serve new
    // entry points with old scripts. Hashed asset URLs remain distinct.
    if (path.startsWith('assets/')) return response
    const body = await response.clone().arrayBuffer()
    if (await intact(path, { body })) return response
    return fallback(path)
  })())
})
