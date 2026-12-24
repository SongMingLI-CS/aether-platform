// Open /tests/offline.html on the local Vite dev server. No network or existing DB is used.
// Each case gets a separate database and a fresh instance of the application modules.
const libraryId = '11223344-1111-4321-8000-123456789012'
const sample = { contentText: '  synthetic 今天  ', contentType: 'TEXT' }
const rawOpen = indexedDB.open.bind(indexedDB)
const check = (ok, detail) => { if (!ok) throw new Error(detail) }
const tick = () => new Promise(resolve => setTimeout(resolve, 20))
const page = content => ({ content, page: 0, size: 100, totalElements: content.length, totalPages: content.length ? 1 : 0 })
const note = id => ({ ...sample, id, version: 0, updatedAt: '2026-01-01T00:00:00Z', createdAt: '2026-01-01T00:00:00Z' })
const response = (data, status = 200, code = 0) => Response.json({ code, data }, { status })

function service() {
  const state = {
    epoch: '1', online: true, legacy: false, lose: false, conflict: false, broken: false,
    notes: [], edges: [], posts: [], searches: 0, lookups: 0, otherWrites: 0, receipts: new Map(),
  }
  state.fetch = async (url, options = {}) => {
    if (!state.online) throw new TypeError('offline')
    const path = new URL(url, location.href).pathname.replace('/api/v1/', '')
    const method = options.method ?? 'GET'
    const headers = new Headers(options.headers)
    if (path === 'capabilities') return state.legacy ? response(null, 404, 40400)
      : response({ libraryId, epoch: state.epoch, protocolVersion: 1, features: state.createOnly ? ['atom-create-v1'] : ['atom-create-v1', 'atom-version-v1'] })
    if (path.startsWith('operations/')) {
      state.lookups++
      const id = state.receipts.get(path.split('/').pop())
      return id ? response({ operationId: path.split('/').pop(), libraryId, epoch: state.epoch,
        resourceId: id, visible: state.notes.some(a => a.id === id), appliedVersion: 0, appliedAt: note(id).createdAt })
        : response(null, 404, 40400)
    }
    if (path === 'atoms' && method === 'POST') {
      const key = headers.get('Idempotency-Key')
      state.posts.push({ key, body: JSON.parse(options.body), libraryId: headers.get('X-Library-Id'), epoch: headers.get('X-Library-Epoch') })
      await tick()
      if (state.conflict) return response(null, 409, 40902)
      let id = key && state.receipts.get(key)
      if (!id) {
        id = 100 + state.notes.length
        state.notes.push({ ...note(id), ...JSON.parse(options.body) })
        if (key) state.receipts.set(key, id)
      }
      if (state.lose) { state.online = false; throw new TypeError('response lost after commit') }
      return response(state.notes.find(n => n.id === id), 201)
    }
    if (method !== 'GET') {
      state.otherWrites++
      if (method === 'DELETE') {
        const id = Number(path.split('/').pop())
        state.expectedVersion = headers.get('X-Expected-Version')
        if (state.expectedVersion !== String(state.notes.find(a => a.id === id)?.version)) return response(null, 412, 41200)
        state.notes = state.notes.filter(a => a.id !== id)
        state.edges = state.edges.filter(e => e.sourceAtomId !== id && e.targetAtomId !== id)
        return response(null)
      }
      return response(null, 400, 40000)
    }
    if (path === 'atoms/search') { state.searches++; return response([]) }
    if (path === 'atoms' || path === 'connections') {
      if (path === 'connections' && state.broken) return response(null, 503, 50000)
      const rows = path === 'atoms' ? state.notes : state.edges
      const params = new URL(url, location.href).searchParams
      const pageNo = Number(params.get('page'))
      const size = Number(params.get('size') ?? '100')
      return response({ ...page(rows), content: rows.slice(pageNo * size, (pageNo + 1) * size), page: pageNo, size })
    }
    const atom = state.notes.find(a => path === 'atoms/' + a.id)
    return atom ? response(atom) : response(null, 404, 40400)
  }
  return state
}

function seedV1(name) {
  return new Promise((resolve, reject) => {
    const open = rawOpen(name, 1)
    open.onupgradeneeded = () => {
      const db = open.result
      const atoms = db.createObjectStore('atoms', { keyPath: 'id' })
      atoms.put(note(-1))
      atoms.put(note(-2))
      db.createObjectStore('connections', { keyPath: 'id' })
      const outbox = db.createObjectStore('outbox', { keyPath: 'id', autoIncrement: true })
      outbox.add({ kind: 'CREATE_ATOM', payload: { ...sample, tempId: -1 }, createdAt: 1 })
      outbox.add({ kind: 'DELETE_ATOM', payload: { id: -1 }, createdAt: 2 })
      db.createObjectStore('meta', { keyPath: 'key' }).put({ key: 'tempIdMap', value: '[[-1,9]]' })
    }
    open.onerror = () => reject(open.error)
    open.onsuccess = () => { open.result.close(); resolve() }
  })
}

// This fixture deliberately leaves the version-only backend cases intact.
function deletingServer(net, win) {
  const original = win.fetch
  const server = { sends: [], queries: [], records: new Map(), mode: 'ok', delta: {}, support: true }
  win.fetch = async (url, init) => {
    if (!net.online) throw new win.TypeError('offline')
    const route = String(url).split('?')[0]
    if (route.endsWith('/capabilities') && server.support) return response({
      libraryId, epoch: net.epoch, protocolVersion: 1, features: ['atom-create-v1', 'atom-version-v1', 'atom-delete-v1'],
    })
    if (route.includes('/operations/')) {
      const key = route.split('/').pop()
      server.queries.push(key)
      const row = server.records.get(key)
      return row ? response({ ...row, ...server.delta }) : response(null, 404, 40400)
    }
    if (init?.method !== 'DELETE') return original(url, init)
    const headers = new Headers(init.headers)
    const key = headers.get('Idempotency-Key')
    const id = Number(route.split('/').pop())
    const version = Number(headers.get('X-Expected-Version'))
    server.sends.push({ key, id, version, epoch: headers.get('X-Library-Epoch') })
    await tick()
    if (server.mode === 'before') throw new win.TypeError('request lost')
    if (!key) return response(null, 400, 40000)
    if (server.records.has(key)) return response(server.records.get(key))
    if (net.notes.find(a => a.id === id)?.version !== version) return response(null, 412, 41200)
    const receipt = { libraryId, epoch: net.epoch, operationId: key, resourceId: id, visible: false,
      appliedVersion: version + 1, appliedAt: note(id).createdAt, kind: 'DELETE' }
    server.records.set(key, receipt)
    net.notes = net.notes.filter(a => a.id !== id)
    if (server.mode === 'lost') { net.online = false; throw new win.TypeError('response lost') }
    return response({ ...receipt, ...server.delta })
  }
  return server
}

function visibility(win) {
  let visible = 'visible'
  Object.defineProperty(win.document, 'visibilityState', { configurable: true, get: () => visible })
  return state => {
    visible = state
    win.document.dispatchEvent(new win.Event('visibilitychange'))
  }
}

async function eventually(test, detail) {
  for (let i = 0; i < 75; i++) { if (await test()) return; await tick() }
  throw new Error(detail)
}

// A versioned server uses decimal strings even above Number.MAX_SAFE_INTEGER.
// Capture only the app's own timer, so the cases do not depend on wall-clock time.
function versioned(net, win) {
  const origin = win.fetch
  const stats = { stamp: '9007199254740992', probes: 0, reads: 0, legacy: false }
  win.fetch = (url, init) => {
    if (String(url).includes('/capabilities')) {
      stats.probes++
      if (!stats.legacy) return response({ libraryId, epoch: net.epoch, protocolVersion: 1,
        features: ['atom-create-v1', 'atom-version-v1', 'atom-delete-v1', 'catalogue-revision-v1'], catalogueRevision: stats.stamp })
    }
    if (String(url).includes('/atoms?')) stats.reads++
    return origin(url, init)
  }
  let scheduled
  win.setInterval = (fn, ms) => {
    if (ms === 5000) scheduled = fn
    return 1
  }
  stats.pulse = async sync => {
    check(scheduled, 'missing scheduled sync')
    scheduled()
    await sync.flush()
  }
  return stats
}

// A9. Start with an empty IDB and collide on the same server IDs and version.
// Count outgoing writes even if the fixture would reject the request itself.
function scopedRows(net) {
  net.notes = [note(7), note(8)]
  net.edges = [{ id: 5, sourceAtomId: 7, targetAtomId: 8, sourceText: 'left', targetText: 'right',
    similarity: 0.8, status: 'PENDING', origin: 'AUTO', createdAt: note(7).createdAt }]
}

async function firstReadCollision({ api, db, net, win }, kind) {
  scopedRows(net)
  const send = win.fetch
  let library = libraryId
  const other = '22223344-1111-4321-8000-123456789012'
  win.fetch = (url, init) => String(url).includes('/capabilities')
    ? response({ libraryId: library, epoch: net.epoch, protocolVersion: 1, features: ['atom-create-v1', 'atom-version-v1'] })
    : send(url, init)
  const query = { page: 0, size: 10 }
  const shown = kind === 'status' ? (await api.listConnections(query)).content
    : kind === 'link' ? (await api.loadGraph(() => true)).atoms
    : kind === 'detail' ? [await api.selectedAtom(7)] : (await api.listAtoms(query)).content
  if (kind === 'link' || kind === 'detail') library = other
  else net.epoch = '2'
  net.notes = net.notes.map(n => ({ ...n, contentText: 'new library' }))
  const [result] = await Promise.allSettled([kind === 'status' ? api.updateConnectionStatus(shown[0].id, 'CONFIRMED')
    : kind === 'link' ? api.connectAtoms(shown[0].id, shown[1].id) : api.deleteAtom(shown[0].id, shown[0].version)])
  check(result.status === 'rejected' && !net.otherWrites && !net.posts.length && net.notes.length === 2,
    'first ' + kind + ' reached the wrong scope')
  check(!(await db.listDeletions()).length, 'wrong scope created a deletion intent')
}

// More than one page in each stream, with every edge pointing at a visible atom.
function graphRows(net, prefix = 'old') {
  scopedRows(net)
  net.notes = Array.from({ length: 102 }, (_, i) => ({ ...note(102 - i), contentText: prefix + (102 - i) }))
  net.edges = Array.from({ length: 101 }, (_, i) => ({
    ...net.edges[0], id: i + 1, sourceAtomId: 1, targetAtomId: i + 2,
    sourceText: prefix + '1', targetText: prefix + (i + 2),
  }))
}

async function tornGraph({ api, net, win }, change) {
  const stats = versioned(net, win)
  graphRows(net)
  const send = win.fetch
  let changed = false
  win.fetch = async (url, init) => {
    const result = await send(url, init)
    if (!changed && String(url).includes('/atoms?page=0')) {
      changed = true
      if (change === 'epoch') net.epoch = '2'
      else if (change === 'downgrade') stats.legacy = true
      else {
        stats.stamp = '9007199254740993'
        net.notes[0] = { ...note(103), contentText: 'new103' }
        net.edges.at(-1).targetAtomId = 103
        net.edges.at(-1).targetText = 'new103'
      }
    }
    return result
  }
  const [read] = await Promise.allSettled([api.loadGraph(() => true)])
  check(changed && read.status === 'rejected', 'published a mixed graph after ' + change)
  check(!net.posts.length && !net.otherWrites, 'read caused a write')
}

const cases = {
  async offlineDesktopStartsAndSyncs({ api, sync, db, win, net }) {
    Object.defineProperty(win.navigator, 'onLine', { configurable: true, value: false })
    const scope = { libraryId, epoch: '1' }
    const rows = []
    const keys = []
    let reachable = true
    win.aether = { invokeBackend: async cmd => {
      if (!reachable) return { offline: true }
      const ok = data => ({ status: 200, body: { code: 0, data } })
      switch (cmd.action) {
        case 'capabilities': return ok({ ...scope, protocolVersion: 1, features: ['atom-create-v1', 'atom-version-v1'] })
        case 'atoms': return ok(page(rows))
        case 'connections': return ok(page([]))
        case 'createAtom':
          keys.push(cmd.operationId)
          rows.push({ ...note(rows.length + 1), ...cmd.draft })
          return ok(rows.at(-1))
        default: throw new Error(cmd.action)
      }
    } }
    await sync.pull()
    const mirror = await db.getMirror()
    check(mirror.lastSyncAt && mirror.library?.libraryId === libraryId, 'desktop skipped local handshake without internet')
    const first = await api.createAtom(sample)
    await sync.flush()
    check(await db.resolveAtomId(first.id) === 1 && keys.length === 1, 'desktop paused local queue while IPC available')
    reachable = false
    const next = await api.createAtom({ ...sample, contentText: 'second on device' })
    await sync.flush()
    const [pending] = await db.listMutations()
    check(pending?.state === 'ready' && keys.length === 1, 'local backend outage lost draft')
    check((await api.searchAtoms('second'))[0]?.atom.id === next.id, 'unavailable IPC did not read local mirror')
    reachable = true
    await sync.pull()
    check(await db.resolveAtomId(next.id) === 2 && keys.length === 2 && keys[1] === pending.operationId &&
      !(await db.listMutations()).length && !net.posts.length, 'local backend recovery duplicated or lost the draft')
  },
  async offlineViewsDoNotRequest({ api, sync, win, net, db }) {
    scopedRows(net)
    await sync.pull()
    const requests = []
    const send = win.fetch
    win.fetch = (...args) => { requests.push(String(args[0])); return send(...args) }
    Object.defineProperty(win.navigator, 'onLine', { configurable: true, value: false })
    const q = { page: 0, size: 10 }
    const list = await api.listAtoms(q)
    const detail = await api.selectedAtom(7)
    const edges = await api.listConnections({ ...q, status: 'PENDING' })
    const near = await api.listAtomConnections(8, q)
    const graph = await api.loadGraph(() => true)
    check(!requests.length, 'sent offline request ' + requests[0])
    check(list.content.length === 2 && detail.id === 7 && edges.content[0].id === 5 && near.content[0].id === 5 &&
      graph.atoms.length === 2 && graph.connections.length === 1, 'offline views lost scoped rows')
    const blocked = await Promise.allSettled([api.deleteAtom(7, 0), api.connectAtoms(7, 8), api.updateConnectionStatus(5, 'IGNORED')])
    check(blocked.every(x => x.status === 'rejected') && !requests.length && !(await db.listDeletions()).length,
      'offline view sent a mutation')
  },
  async offlineKeywordRecovery({ api, sync, net, win, db }) {
    scopedRows(net)
    await sync.pull()
    Object.defineProperty(win.navigator, 'onLine', { configurable: true, value: false })
    const draft = await api.createAtom({ ...sample, contentText: 'River walk 河岸' })
    await sync.flush()
    const [intent] = await db.listMutations()
    const modes = []
    const original = await api.searchAtoms('  SynTHETIC 今天  ', 1, (...args) => modes.push(args))
    const hits = await api.searchAtoms('river WALK', 8)
    check(original.length === 1 && original[0].atom.id === 8 && !('score' in original[0]) &&
      modes.length === 1 && modes[0][0] && modes[0][1], 'offline keyword limit, ordering or mode')
    check(hits.length === 1 && hits[0].atom.id === draft.id && draft.id < 0 &&
      (await api.selectedAtom(draft.id)).contentText === draft.contentText, 'could not open local result')
    check(!(await api.searchAtoms('unknown')).length && !net.searches && !net.posts.length, 'queried remote while offline')
    Object.defineProperty(win.navigator, 'onLine', { configurable: true, value: true })
    await sync.pull()
    await sync.pull()
    const resolved = await api.selectedAtom(draft.id)
    check(resolved.id === 102 && resolved.contentText === draft.contentText && net.posts.length === 1 &&
      net.posts[0].key === intent.operationId && !(await db.listMutations()).length, 'selection or intent lost on reconnect')
    await api.deleteAtom(resolved.id, resolved.version)
    const [gone] = await Promise.allSettled([api.selectedAtom(draft.id)])
    check(gone.status === 'rejected', 'deleted local selection resurrected')
  },
  async offlineKeywordScope({ api, sync, net, win, db }) {
    const loose = await db.queueAtom({ ...sample, contentText: 'unbound' })
    scopedRows(net)
    await sync.pull()
    await db.invalidateAtom(7, { libraryId, epoch: '1' })
    net.online = false // OS still reports online
    const hits = await api.searchAtoms('synthetic')
    const [hidden] = await Promise.allSettled([api.selectedAtom(loose.id)])
    check(hits.length === 1 && hits[0].atom.id === 8 && !(await api.searchAtoms('unbound')).length &&
      hidden.status === 'rejected', 'deleted or unbound result exposed')
    const wrong = { libraryId, epoch: '2' }
    const [edges] = await Promise.allSettled([db.getAllConnections(wrong)])
    check(edges.status === 'rejected', 'stale connection scope accepted')
    await db.observeLibrary(wrong)
    Object.defineProperty(win.navigator, 'onLine', { configurable: true, value: false })
    const rejected = await Promise.allSettled([api.searchAtoms('synthetic'), api.selectedAtom(8),
      api.listConnections({ page: 0, size: 10 }), api.loadGraph(() => true)])
    check(rejected.every(x => x.status === 'rejected'), 'offline selection crossed a restore epoch')
  },
  async offlineKeywordNeedsCompleteMirror({ api, db, win }) {
    await db.observeLibrary({ libraryId, epoch: '1' })
    Object.defineProperty(win.navigator, 'onLine', { configurable: true, value: false })
    const attempts = await Promise.allSettled([api.searchAtoms('synthetic'), api.listConnections({ page: 0, size: 10 })])
    check(attempts.every(x => x.status === 'rejected'), 'missing mirror reported as an empty catalogue')
  },
  async offlineMidReadChange({ api, net, sync, db, win }) {
    scopedRows(net)
    await sync.pull()
    for (const read of [() => api.listConnections({ page: 0, size: 10 }), () => api.searchAtoms('synthetic'),
      () => api.selectedAtom(8)]) {
      await db.observeLibrary({ libraryId, epoch: '1' })
      let called = false
      win.fetch = async () => {
        called = true
        await db.observeLibrary({ libraryId, epoch: '2' })
        throw new win.TypeError('network gone')
      }
      const [attempt] = await Promise.allSettled([read()])
      check(called && attempt.status === 'rejected', 'read accepted a mirror invalidated in flight')
    }
  },
  async searchErrorsAreNotOffline({ api, net, win, sync }) {
    scopedRows(net)
    await sync.pull()
    for (const status of [401, 404, 409, 429, 503]) {
      win.fetch = async () => response(null, status, status * 100)
      let fallback = false
      const [attempt] = await Promise.allSettled([api.searchAtoms('synthetic', 8, () => { fallback = true })])
      check(!fallback && attempt.status === 'rejected' && attempt.reason.status === status, 'masked search error ' + status)
    }
    win.fetch = async () => Response.json({ invalid: true })
    const [attempt] = await Promise.allSettled([api.searchAtoms('synthetic')])
    check(attempt.status === 'rejected', 'invalid search response became an offline result')
  },
  async offlineDesktopStillReadsLoopback({ api, win, net, sync }) {
    scopedRows(net)
    await sync.pull()
    const actions = []
    Object.defineProperty(win.navigator, 'onLine', { configurable: true, value: false })
    win.aether = { invokeBackend: async command => {
      actions.push(command.action)
      return { status: 200, body: { code: 0, data: command.action === 'atom'
        ? { ...note(7), contentText: 'local backend' } : [{ atom: note(7), score: 0.5 }] } }
    } }
    const detail = await api.selectedAtom(7)
    const hits = await api.searchAtoms('synthetic')
    check(detail.contentText === 'local backend' && hits[0]?.score === 0.5 && actions.join(',') === 'atom,search',
      'desktop transport was disabled by the browser network hint')
  },
  async readOnlyScopeSurvivesStorageRecovery({ api, win, net, sync, reopen }) {
    scopedRows(net)
    const open = win.indexedDB.open
    win.indexedDB.open = () => { throw new win.DOMException('denied', 'SecurityError') }
    const visible = await api.listAtoms({ page: 0, size: 10 })
    check(visible.content.length === 2 && sync.existingIdRestriction?.() === 'unscoped', 'unscoped window not marked')
    win.indexedDB.open = open
    await sync.pull()
    check(sync.existingIdRestriction() === 'unscoped', 'a later pull authorized unscoped IDs')
    const blocked = await Promise.allSettled([api.deleteAtom(7, 0), api.connectAtoms(7, 8), api.updateConnectionStatus(5, 'IGNORED')])
    check(blocked.every(r => r.status === 'rejected') && !net.otherWrites, 'unscoped mutation reached backend')
    const fresh = await reopen()
    await fresh.api.listConnections({ page: 0, size: 10 })
    check(!fresh.sync.existingIdRestriction(), 'a new verified window inherited an obsolete lock')
  },
  async readOnlyScopedInterruption({ api, win, net, sync }) {
    scopedRows(net)
    await sync.pull()
    await api.listConnections({ page: 0, size: 10 })
    const transaction = win.IDBDatabase.prototype.transaction
    win.IDBDatabase.prototype.transaction = () => { throw new win.DOMException('denied', 'SecurityError') }
    const visible = await api.listConnections({ page: 0, size: 10 })
    check(visible.content.length === 1 && sync.existingIdRestriction?.() === 'storage', 'unavailable storage not reported')
    const blocked = await Promise.allSettled([api.deleteAtom(7, 0), api.connectAtoms(7, 8), api.updateConnectionStatus(5, 'IGNORED')])
    check(blocked.every(r => r.status === 'rejected') && !net.otherWrites, 'mutation despite unavailable storage')
    win.IDBDatabase.prototype.transaction = transaction
    await api.listConnections({ page: 0, size: 10 })
    check(!sync.existingIdRestriction(), 'a scoped view remained locked after verified recovery')
  },
  async committedConnectionSignal({ api, sync, net, win, db, reopen }) {
    scopedRows(net)
    await sync.pull()
    await api.listConnections({ page: 0, size: 10 })
    const other = await reopen()
    other.sync.startSync()
    await other.sync.pull()
    await tick()
    const peer = []
    other.win.addEventListener('aether:mirror-updated', event => peer.push(event.detail ?? null))
    const broadcasts = []
    const post = win.BroadcastChannel.prototype.postMessage
    win.BroadcastChannel.prototype.postMessage = function (body) {
      broadcasts.push(body)
      return post.call(this, body)
    }
    const send = win.fetch
    win.fetch = (url, init) => init?.method === 'PATCH'
      ? response({ ...net.edges[0], status: 'CONFIRMED' }) : send(url, init)
    const notices = []
    let saved
    win.addEventListener('aether:mirror-updated', event => {
      saved = event
      notices.push([event.detail, sync.isConnectionUpdate?.(event), db.getAllConnections()])
    })
    await api.updateConnectionStatus(5, 'CONFIRMED')
    await eventually(() => peer.length > 0, 'peer was not notified')
    check(notices.length === 1 && notices[0][0] === 'connections' && notices[0][1] &&
      (await notices[0][2])[0]?.status === 'CONFIRMED', 'missing same-window committed connection change')
    check(JSON.stringify(broadcasts) === '["refresh"]' && peer.every(value => value === null), 'peer signal disclosed business data')
    check(!sync.isConnectionUpdate(saved), 'old event could be replayed as a trusted partial refresh')
    win.dispatchEvent(saved)
    win.dispatchEvent(new win.CustomEvent('aether:mirror-updated', { detail: 'connections' }))
    check(notices.slice(1).every(entry => !entry[1]), 'ordinary mirror notification bypassed invalidation')
  },
  async connectionUpdateAvoidsFullCacheScan({ api, sync, net, win }) {
    scopedRows(net)
    await sync.pull()
    await api.listConnections({ page: 0, size: 10 })
    const send = win.fetch
    win.fetch = (url, init) => init?.method === 'PATCH' ? response({ ...net.edges[0], status: 'CONFIRMED' }) : send(url, init)
    const all = win.IDBObjectStore.prototype.getAll
    let scans = 0
    win.IDBObjectStore.prototype.getAll = function (...args) {
      if (this.name === 'connections') scans++
      return all.apply(this, args)
    }
    const signals = []
    win.addEventListener('aether:mirror-updated', event => signals.push(event.detail))
    await api.updateConnectionStatus(5, 'CONFIRMED')
    check(!scans && signals.length === 1 && signals[0] === 'connections', 'connection write scanned every edge or lacked commit evidence')
  },
  async skippedConnectionCacheRequiresFullRefresh({ api, sync, net, win, db }) {
    scopedRows(net)
    await sync.pull()
    await api.listConnections({ page: 0, size: 10 })
    const send = win.fetch
    win.fetch = async (url, init) => {
      if (init?.method !== 'PATCH') return send(url, init)
      await db.invalidateAtom(7, (await db.getMirror()).library)
      return response({ ...net.edges[0], status: 'CONFIRMED' })
    }
    const notices = []
    win.addEventListener('aether:mirror-updated', event => notices.push(event.detail))
    await api.updateConnectionStatus(5, 'CONFIRMED')
    check(notices.length === 1 && !notices[0] && !(await db.getAllConnections()).length, 'missing endpoint received a partial refresh')
  },
  async abortedConnectionCacheRequiresFullRefresh({ api, sync, net, win, db }) {
    scopedRows(net)
    await sync.pull()
    await api.listConnections({ page: 0, size: 10 })
    const send = win.fetch
    win.fetch = (url, init) => init?.method === 'PATCH' ? response({ ...net.edges[0], status: 'CONFIRMED' }) : send(url, init)
    const put = win.IDBObjectStore.prototype.put
    win.IDBObjectStore.prototype.put = function (...args) {
      const request = put.apply(this, args)
      if (this.name === 'connections') this.transaction.abort()
      return request
    }
    const notices = []
    win.addEventListener('aether:mirror-updated', event => notices.push(event.detail))
    const [outcome] = await Promise.allSettled([api.updateConnectionStatus(5, 'CONFIRMED')])
    check(outcome.status === 'rejected' && notices.length === 1 && !notices[0] &&
      (await db.getAllConnections())[0].status === 'PENDING', 'aborted cache write reported as a verified change')
  },
  async changedConnectionScopeRequiresFullRefresh({ api, sync, net, win, db }) {
    scopedRows(net)
    await sync.pull()
    await api.listConnections({ page: 0, size: 10 })
    const send = win.fetch
    win.fetch = async (url, init) => {
      if (init?.method !== 'PATCH') return send(url, init)
      await db.observeLibrary({ libraryId, epoch: '2' })
      return response({ ...net.edges[0], status: 'CONFIRMED' })
    }
    const notices = []
    win.addEventListener('aether:mirror-updated', event => notices.push(event.detail))
    const [outcome] = await Promise.allSettled([api.updateConnectionStatus(5, 'CONFIRMED')])
    check(outcome.status === 'rejected' && notices.length === 1 && !notices[0] &&
      (await db.getMirror()).changed, 'new epoch was incorrectly treated as a connection-only update')
  },
  async pagingSameTotal({ api, net, win }) {
    graphRows(net)
    const info = versioned(net, win)
    const start = await api.listAtoms({ page: 0, size: 50 })
    const mid = await api.listAtoms({ page: 1, size: 50 })
    net.notes[0] = note(103)
    info.stamp = '9007199254740993'
    const end = await api.listAtoms({ page: 2, size: 50 })
    check(start.snapshot === mid.snapshot && end.snapshot !== start.snapshot &&
      start.totalElements === end.totalElements && end.content.length === 2, 'equal total hid a revision change')
  },
  async pagingLostNetwork({ api, sync, net, win, db }) {
    graphRows(net)
    const info = versioned(net, win)
    await sync.pull()
    info.stamp = '9007199254740993'
    graphRows(net, 'new')
    const first = await api.listAtoms({ page: 0, size: 50 })
    net.online = false
    const next = await api.listAtoms({ page: 1, size: 50 })
    const last = await api.listAtoms({ page: 2, size: 50 })
    check(first.content[0].contentText === 'new102' && next.content[0].contentText === 'old52' &&
      first.snapshot !== next.snapshot && next.snapshot === last.snapshot, 'online and offline pages had the same snapshot')
    const local = await db.queueAtom(sample)
    const changed = await api.listAtoms({ page: 0, size: 50 })
    check(changed.snapshot !== next.snapshot && changed.content[0].id === local.id, 'local inserts did not invalidate offsets')
  },
  async pagingDraftAcrossRevision({ api, db, sync, net, win }) {
    graphRows(net)
    net.broken = true
    const info = versioned(net, win)
    await sync.pull()
    check(!(await db.getMirror()).lastSyncAt, 'fixture needs an interrupted first pull')
    const draft = await db.queueAtom(sample)
    const send = win.fetch
    let changed = false
    win.fetch = async (url, init) => {
      const result = await send(url, init)
      if (!changed && String(url).includes('/atoms?page=0')) {
        changed = true
        net.notes.splice(49, 1, note(103))
        info.stamp = '9007199254740993'
      }
      return result
    }
    const [mixed] = await Promise.allSettled([api.listAtoms({ page: 1, size: 50 })])
    check(changed && mixed.status === 'rejected', 'draft caused mixed remote pages')
    win.fetch = send
    const next = await api.listAtoms({ page: 1, size: 50 })
    check(next.content.length === 50 && next.content[0].id === 103 &&
      next.content.at(-1).id === 4 && !net.posts.length && (await db.getAllAtoms())[0].id === draft.id,
      'stable retry used the wrong draft offset')
  },
  async listPendingDelete({ api, db, net, sync, win }) {
    scopedRows(net)
    versioned(net, win)
    await sync.pull()
    const row = await db.beginDeletion(7, 0, (await db.getMirror()).library)
    const first = await api.listAtoms({ page: 0, size: 50 })
    check(first.content.map(n => n.id).join() === '8' && !net.otherWrites && !net.lookups,
      'unresolved deletion reappeared on online list')
    await db.finishDeletion(row)
    const restored = await api.listAtoms({ page: 0, size: 50 })
    check(restored.totalElements === 2 && restored.snapshot !== first.snapshot, 'released deletion did not refresh')
  },
  async pagingRejectsDuplicate({ api, net, win }) {
    graphRows(net)
    versioned(net, win)
    net.notes[1] = net.notes[0]
    const [invalid] = await Promise.allSettled([api.listAtoms({ page: 0, size: 50 })])
    check(invalid.status === 'rejected', 'duplicate IDs accepted in a single page')
  },
  graphSameTotal: env => tornGraph(env, 'equal-size replacement'),
  graphChangedEpoch: env => tornGraph(env, 'epoch'),
  graphProtocolChanged: env => tornGraph(env, 'downgrade'),
  async graphMirrorHit({ api, sync, net, win, db }) {
    graphRows(net)
    const stats = versioned(net, win)
    await sync.pull()
    const send = win.fetch
    const paths = []
    win.fetch = (url, init) => { paths.push(String(url)); return send(url, init) }
    const local = await db.queueAtom(sample)
    const result = await api.loadGraph(() => true)
    check(result.atoms.length === 103 && result.atoms[0].id === local.id && result.connections.length === 101,
      'incomplete cached graph or missing draft')
    check(paths.every(url => url.includes('/capabilities')) && paths.length <= 1, 'mirror hit redownloaded catalogue pages')
    check(result.connections.every(e => e.reason === '内容语义相近，疑似相关'), 'graph reason not sanitized')
    check(!net.posts.length && !net.otherWrites && stats.reads === 2, 'graph read changed outbox or downloaded notes')
  },
  async graphSecondPageOffline({ api, sync, net, win }) {
    const stats = versioned(net, win)
    graphRows(net)
    await sync.pull()
    graphRows(net, 'new')
    stats.stamp = '9007199254740993'
    const send = win.fetch
    let fault = false
    win.fetch = (url, init) => {
      if (String(url).includes('/atoms?page=1')) {
        fault = true
        throw new win.TypeError('second page disconnected')
      }
      return send(url, init)
    }
    const graph = await api.loadGraph(() => true)
    check(fault && graph.atoms.length === 102 && graph.connections.length === 101, 'incomplete fallback')
    check(graph.atoms.every(n => n.contentText === 'old' + n.id) &&
      graph.connections.every(e => e.sourceText === 'old1'), 'network and cached pages were mixed')
  },
  async graphDeletionsAndCreates({ api, net, db, win, sync }) {
    scopedRows(net)
    versioned(net, win)
    await sync.pull()
    const { library } = await db.getMirror()
    await db.beginDeletion(7, 0, library)
    const local = await db.queueAtom(sample)
    const [pending] = await db.listMutations()
    await db.transition(pending, 'verify')
    net.notes.unshift(note(9))
    net.edges.push({ ...net.edges[0], id: 6, sourceAtomId: 9 })
    const graph = await api.loadGraph(() => true)
    check(graph.atoms.map(n => n.id).join() === local.id + ',8' && !graph.connections.length,
      'unresolved deletion or unverified server copy exposed')
    check(!net.posts.length && !net.otherWrites && !net.lookups, 'graph replayed an intent')
  },
  async graphNoStorageStillConsistent({ api, win, net }) {
    win.indexedDB.open = () => { throw new win.DOMException('disabled', 'SecurityError') }
    const stats = versioned(net, win)
    graphRows(net)
    const sent = win.fetch
    let pages = 0
    win.fetch = (url, init) => {
      if (!String(url).includes('/capabilities')) {
        pages++
        const headers = new Headers(init?.headers)
        check(headers.get('X-Library-Id') === libraryId && headers.get('X-Library-Epoch') === '1', 'unscoped graph page')
      }
      return sent(url, init)
    }
    const result = await api.loadGraph(() => true)
    check(stats.probes === 2 && pages === 4 && result.atoms.length === 102 && result.connections.length === 101,
      'read-only snapshot did not use both revision checks')
  },
  async graphRejectsDanglingEdges({ net, api, win }) {
    scopedRows(net)
    versioned(net, win)
    net.edges[0].sourceAtomId = 999
    const [result] = await Promise.allSettled([api.loadGraph(() => true)])
    check(result.status === 'rejected', 'dangling edge was published')
  },
  async graphCancelWithCache({ api, sync, net, win }) {
    const stats = versioned(net, win)
    graphRows(net)
    await sync.pull()
    stats.stamp = '9007199254740993'
    const send = win.fetch
    let current = true
    win.fetch = (url, init) => {
      if (String(url).includes('/atoms?page=1')) {
        current = false
        throw new win.TypeError('no longer on graph screen')
      }
      return send(url, init)
    }
    const [result] = await Promise.allSettled([api.loadGraph(() => current)])
    check(!current && result.status === 'rejected' && result.reason.name === 'AbortError',
      'superseded view fell back to disk')
  },
  firstDisplayDelete: env => firstReadCollision(env, 'delete'),
  firstDisplayLink: env => firstReadCollision(env, 'link'),
  firstDisplayStatus: env => firstReadCollision(env, 'status'),
  firstDisplayDetail: env => firstReadCollision(env, 'detail'),
  async firstReadHeadersAndSameScopeWrite({ api, db, win, net }) {
    scopedRows(net)
    const send = win.fetch
    const unscoped = []
    let probes = 0
    win.fetch = (url, init) => {
      if (String(url).includes('/capabilities')) probes++
      else {
        const headers = new Headers(init?.headers)
        if (headers.get('X-Library-Id') !== libraryId || headers.get('X-Library-Epoch') !== '1') unscoped.push(url)
      }
      return send(url, init)
    }
    const { atoms } = await api.loadGraph(() => true)
    await api.searchAtoms('synthetic')
    await api.listAtoms({ page: 0, size: 10 })
    check(!unscoped.length && probes === 1, 'initial catalogue was not scoped once for all parallel reads')
    await api.deleteAtom(atoms[0].id, atoms[0].version)
    check(probes === 2 && net.otherWrites === 1 && net.notes.length === 1 && !(await db.listDeletions()).length,
      'same-scope versioned delete was not checked once')
  },
  async unavailableFirstIdentity({ api, db, win, net }) {
    scopedRows(net)
    const send = win.fetch
    win.fetch = (url, init) => String(url).includes('/capabilities')
      ? Promise.reject(new win.TypeError('first identity unavailable')) : send(url, init)
    const [first] = await Promise.allSettled([api.listAtoms({ page: 0, size: 10 })])
    win.fetch = send
    net.epoch = '2'
    const writes = await Promise.allSettled([api.deleteAtom(7, 0), api.connectAtoms(7, 8), api.updateConnectionStatus(5, 'CONFIRMED')])
    check(first.status === 'rejected' && writes.every(r => r.status === 'rejected') && !net.otherWrites && !(await db.getMirror()).library,
      'missing display identity became a first write authorization')
    check((await api.listAtoms({ page: 0, size: 10 })).content.length === 2, 'identity recovery requires a reload')
  },
  async firstDisplayNoStorage({ api, win, net, sync }) {
    scopedRows(net)
    const open = win.indexedDB.open
    win.indexedDB.open = () => { throw new win.DOMException('storage disabled', 'SecurityError') }
    const { atoms, connections } = await api.loadGraph(() => true)
    check(atoms.length === 2 && connections.length === 1 && (await api.selectedAtom(7)).id === 7, 'lost read-only catalogue')
    const blocked = await Promise.allSettled([api.deleteAtom(7, 0), api.connectAtoms(7, 8), api.updateConnectionStatus(5, 'IGNORED')])
    check(blocked.every(r => r.status === 'rejected') && !net.otherWrites, 'write escaped disabled storage')
    win.indexedDB.open = open
    net.epoch = '2'
    await sync.pull()
    await Promise.allSettled([api.deleteAtom(7, 0), api.connectAtoms(7, 8), api.updateConnectionStatus(5, 'IGNORED')])
    check(!net.otherWrites && net.notes.length === 2, 'storage recovery rebound old display to a new scope')
  },
  async createOnlyCannotMutateDisplayedRows({ api, net, sync }) {
    scopedRows(net)
    await sync.pull()
    net.createOnly = true
    const attempts = await Promise.allSettled([api.deleteAtom(7, 0), api.connectAtoms(7, 8), api.updateConnectionStatus(5, 'IGNORED')])
    check(attempts.every(r => r.status === 'rejected') && !net.otherWrites, 'mutation downgraded to create-only protocol')
  },
  async deletionCapabilityCannotDowngrade({ api, net, win, sync, db, reopen }) {
    scopedRows(net)
    const send = win.fetch
    deletingServer(net, win)
    await sync.pull()
    const shown = (await api.listAtoms({ page: 0, size: 10 })).content[0]
    win.fetch = send
    const [result] = await Promise.allSettled([api.deleteAtom(shown.id, shown.version)])
    check(result.status === 'rejected' && !net.otherWrites && (await db.getAllAtoms()).length === 2 &&
      !(await db.listDeletions()).length, 'receipt-capable deletion downgraded to an unkeyed request')
    const other = await reopen()
    await other.sync.pull()
    const [retry] = await Promise.allSettled([other.api.deleteAtom(shown.id, shown.version)])
    check(retry.status === 'rejected' && !net.otherWrites && (await other.db.getAllAtoms()).length === 2,
      'reopening the page forgot the deletion receipt requirement')
  },
  async sameWindowConnectionEvents({ api, net, win, sync, db }) {
    scopedRows(net)
    await sync.pull()
    const send = win.fetch
    let release
    const wait = new Promise(resolve => { release = resolve })
    let started = false
    win.fetch = async (url, init) => {
      if (init?.method === 'PATCH') {
        started = true
        await wait
        return response({ ...net.edges[0], status: 'CONFIRMED' })
      }
      if (init?.method === 'POST') return response({ ...net.edges[0], origin: 'MANUAL', status: 'CONFIRMED', similarity: 1 })
      return send(url, init)
    }
    const saving = api.updateConnectionStatus(5, 'CONFIRMED')
    await eventually(() => started, 'connection request not started')
    // The new view mounts in this same window before the former view resolves.
    const observations = []
    win.addEventListener('aether:mirror-updated', () => observations.push(db.getAllConnections()))
    release()
    await saving
    check(observations.length === 1 && (await observations[0])[0]?.status === 'CONFIRMED', 'missing local status commit event')
    await api.connectAtoms(7, 8)
    check(observations.length === 2 && (await observations[1])[0]?.origin === 'MANUAL', 'missing local manual-link event')
    win.fetch = async () => response(null, 503, 50000)
    await Promise.allSettled([api.connectAtoms(7, 8)])
    check(observations.length === 2, 'failed write announced as a local commit')
  },
  async catalogueRecoversWhenFirstContactFails({ sync, net, win, db }) {
    visibility(win)
    const info = versioned(net, win)
    net.notes = [note(7)]
    const send = win.fetch
    win.fetch = async () => { throw new win.TypeError('temporary network interruption') }
    sync.startSync()
    await sync.flush()
    check(!(await db.getMirror()).lastSyncAt, 'initial error marked as fresh')
    win.fetch = send
    await info.pulse(sync)
    check((await db.getAllAtoms())[0]?.id === 7 && info.reads === 1, 'active tab never retried first contact')
    await info.pulse(sync)
    check(info.reads === 1 && !net.posts.length, 'successful recovery did not settle')
  },
  async catalogueFirstProbeObservesRetryAfter({ sync, net, win, db }) {
    visibility(win)
    const info = versioned(net, win)
    const send = win.fetch
    const original = win.Date.now
    const start = original()
    try {
      win.fetch = async () => new win.Response('', { status: 503, headers: { 'Retry-After': '120' } })
      sync.startSync()
      await sync.flush()
      win.fetch = send
      win.Date.now = () => start + 60000
      await info.pulse(sync)
      check(info.probes === 0, 'initial Retry-After ignored')
      win.Date.now = () => start + 125000
      await info.pulse(sync)
      check((await db.getMirror()).lastSyncAt && info.reads === 1, 'server cooldown never released')
    } finally { win.Date.now = original }
  },
  async catalogueReturnsToOriginalScope({ sync, net, win, db }) {
    const show = visibility(win)
    const info = versioned(net, win)
    net.notes = [note(8)]
    sync.startSync()
    await sync.pull()
    net.epoch = '2'
    await info.pulse(sync)
    check((await db.getMirror()).changed && !(await db.getAllAtoms()).length, 'scope not hidden')
    const reads = info.reads
    let changes = 0
    win.addEventListener('aether:mirror-updated', () => changes++)
    net.epoch = '1'
    show('hidden')
    show('visible')
    await eventually(async () => !(await db.getMirror()).changed && info.reads > reads, 'original scope not fetched')
    await eventually(() => changes > 0, 'unchanged restored library did not wake the view')
    check((await db.getAllAtoms())[0]?.id === 8 && !net.posts.length, 'restored wrong scope')
  },
  async cataloguePulse({ db, sync, net, win }) {
    const show = visibility(win)
    const info = versioned(net, win)
    net.notes = [note(1)]
    sync.startSync()
    await sync.pull()
    check((await db.getMirror()).catalogueRevision === info.stamp, 'initial snapshot lost its revision')
    const { probes, reads } = info
    await info.pulse(sync)
    check(info.probes === probes + 1 && info.reads === reads, 'unchanged probe downloaded pages or was skipped')
    const current = (await db.getMirror()).revision
    show('hidden')
    info.stamp = '9007199254740993'
    net.notes = [note(2)]
    await info.pulse(sync)
    check(info.probes === probes + 1 && (await db.getMirror()).revision === current, 'hidden probe ran')
    show('visible')
    await eventually(async () => (await db.getMirror()).catalogueRevision === info.stamp, 'resume missed update')
    const before = info.reads
    net.notes = [note(3)]
    info.stamp = '9007199254740994'
    await info.pulse(sync)
    check(info.reads === before + 1 && (await db.getAllAtoms())[0]?.id === 3, 'running tab missed a committed change')
    check(!net.posts.length && !net.otherWrites, 'read probe sent a write')
  },
  async catalogueRaceWithSameCount({ db, sync, net, win }) {
    const info = versioned(net, win)
    net.notes = [note(1)]
    await sync.pull()
    const verified = await db.getMirror()
    const draft = await db.queueAtom(sample)
    net.notes = Array.from({ length: 101 }, (_, index) => note(index + 2))
    info.stamp = '9007199254740993'
    const fetch = win.fetch
    let raced = false
    win.fetch = async (url, init) => {
      const result = await fetch(url, init)
      if (!raced && String(url).includes('/atoms?')) {
        raced = true
        net.notes = [...net.notes.slice(1), note(999)]
        info.stamp = '9007199254740994'
      }
      return result
    }
    check(await sync.refreshCatalogue() === 'error' && raced, 'torn snapshot was accepted')
    check((await db.getMirror()).revision === verified.revision, 'mixed pages replaced last good snapshot')
    const rows = await db.getAllAtoms()
    check(rows.length === 2 && rows.some(r => r.id === draft.id) && rows.some(r => r.id === 1), 'draft or old snapshot lost')
    check(await sync.refreshCatalogue() === 'pending', 'fresh snapshot did not recover')
    const after = await db.getAllAtoms()
    check(after.length === 102 && after.some(r => r.id === 999) && !after.some(r => r.id === 2), 'recovery incomplete')
    check(!net.posts.length && !net.otherWrites, 'catalogue recovery sent a write')
  },
  async catalogueInvalidOrLegacy({ db, sync, net, win }) {
    visibility(win)
    const info = versioned(net, win)
    net.notes = [note(1)]
    sync.startSync()
    await sync.pull()
    const before = (await db.getMirror()).revision
    for (const bad of ['-1', '02', '1.0', 3, undefined, '1'.repeat(20)]) {
      info.stamp = bad
      check(await sync.refreshCatalogue() === 'error', 'invalid revision accepted')
    }
    check((await db.getMirror()).revision === before, 'malformed metadata advanced mirror')
    info.legacy = true
    net.notes = [note(9)]
    check(await sync.refreshCatalogue() === 'updated', 'legacy full read stopped working')
    const old = info.probes
    await info.pulse(sync)
    check(info.probes === old && (await db.getMirror()).catalogueRevision === undefined, 'legacy backend polled forever')
    check((await db.getAllAtoms())[0].id === 9, 'legacy snapshot not applied')
  },
  async unresolvedDeletionDoesNotPollEveryPage({ api, db, sync, net, win }) {
    visibility(win)
    const server = deletingServer(net, win)
    const info = versioned(net, win)
    net.notes = [note(1), note(2)]
    sync.startSync()
    await sync.pull()
    server.mode = 'before'
    const [attempt] = await Promise.allSettled([api.deleteAtom(1, 0)])
    check(attempt.status === 'rejected' && (await db.listDeletions()).length === 1, 'missing unresolved deletion')
    const { reads, probes } = info
    await info.pulse(sync)
    await info.pulse(sync)
    check(info.reads === reads && info.probes === probes && !server.queries.length, 'pending deletion polled entire library')
    check(!((await db.getAllAtoms()).some(n => n.id === 1)) && server.sends.length === 1, 'implied deletion replay')
    const [intent] = await db.listDeletions()
    await sync.dismissDeletion(intent)
    check((await db.getAllAtoms()).length === 2 && server.sends.length === 1, 'manual reconciliation lost row')
    info.stamp = '9007199254740993'
    net.notes = [note(2)]
    await info.pulse(sync)
    check((await db.getAllAtoms()).length === 1 && server.sends.length === 1, 'did not resume after dismissal')
  },
  async catalogueScopeAndThrottle({ db, sync, net, win }) {
    visibility(win)
    const info = versioned(net, win)
    net.notes = [note(1)]
    sync.startSync()
    await sync.pull()
    await db.queueAtom(sample)
    const [row] = await db.listMutations()
    await db.transition(row, 'verify')
    await db.deferDelivery(row, 429, Date.now() + 60000)
    const before = info.probes
    await info.pulse(sync)
    check(info.probes === before && !net.posts.length && !net.lookups, 'whole queue throttle bypassed')
    net.epoch = '2'
    check(await sync.refreshCatalogue() === 'changed' && !(await db.getAllAtoms()).length, 'library changed but old data exposed')
    check((await db.listMutations()).length === 1 && !net.posts.length, 'scope change lost a draft')
  },
  async isolatedDeleteVerification({ api, db, sync, net, win }) {
    const server = deletingServer(net, win)
    net.notes = [note(1), note(2), note(3)]
    await sync.pull()
    const verifiedAt = (await db.getMirror()).lastSyncAt
    server.mode = 'lost'
    for (const id of [1, 2]) {
      net.online = true
      await Promise.allSettled([api.deleteAtom(id, 0)])
    }
    net.online = true
    const [first, second] = await db.listDeletions()
    server.records.set(first.operationId, { ...server.records.get(first.operationId), resourceId: 99 })
    net.notes = [note(4)]
    const state = await sync.refreshCatalogue()
    const left = await db.listDeletions()
    check(left.length === 1 && left[0].operationId === first.operationId && server.queries.includes(second.operationId),
      'one invalid receipt blocked an unrelated verification')
    check((await db.getAllAtoms()).map(a => a.id).join() === '4' && state === 'pending' &&
      (await db.getMirror()).lastSyncAt === verifiedAt, 'invalid receipt blocked a safe mirror refresh or advanced the sync time')
    check(server.sends.length === 2, 'background recovery resent a DELETE')
  },
  async deleteLookupUnavailable({ api, db, sync, net, win }) {
    const server = deletingServer(net, win)
    net.notes = [note(1), note(2)]
    await sync.pull()
    server.mode = 'before'
    await Promise.allSettled([api.deleteAtom(1, 0)])
    const previous = win.fetch
    win.fetch = (url, init) => String(url).includes('/operations/') ? response(null, 503, 50000) : previous(url, init)
    net.notes = [note(1), note(3)]
    const status = await sync.refreshCatalogue()
    check(status === 'pending' && (await db.getAllAtoms()).map(a => a.id).join() === '3', 'receipt outage blocked independent changes')
    check(server.sends.length === 1 && (await db.listDeletions()).length === 1, 'uncertain deletion lost or replayed')
    win.fetch = (url, init) => String(url).includes('/operations/') ? response(null, 403, 40300) : previous(url, init)
    net.notes.push(note(4))
    check(await sync.refreshCatalogue() === 'error' && (await db.getAllAtoms()).length === 1, 'continued past a scope or permission failure')
  },
  async foregroundReadOnly({ db, sync, net, win }) {
    net.notes = [note(1), note(2)]
    const show = visibility(win)
    sync.startSync()
    await sync.pull()
    await tick()
    let reads = 0
    let changes = 0
    const original = win.fetch
    win.fetch = (url, init) => {
      if (String(url).includes('/atoms?')) reads++
      return original(url, init)
    }
    win.addEventListener('aether:mirror-updated', () => changes++)
    const pending = await db.queueAtom(sample)
    const [row] = await db.listMutations()
    await db.transition(row, 'verify')
    await db.deferDelivery(row, 50000)
    const [saved] = await db.listMutations()
    show('hidden')
    net.notes = [note(2), note(3)]
    await tick()
    check(!reads, 'hidden page fetched data')
    show('visible')
    show('visible')
    await eventually(() => changes > 0, 'returning to the app did not refresh')
    const ids = (await db.getAllAtoms()).map(n => n.id)
    check(reads === 1 && changes === 1 && ids.length === 2 && ids.includes(pending.id) && ids.includes(2),
      'stale, duplicate or unconfirmed data after foreground read')
    check(!net.posts.length && !net.lookups && !net.otherWrites &&
      JSON.stringify((await db.listMutations())[0]) === JSON.stringify(saved), 'foreground event changed the pending intent')
  },
  async returnDuringSnapshot({ db, sync, net, win }) {
    const show = visibility(win)
    net.notes = [note(1)]
    sync.startSync()
    await sync.pull()
    await tick()
    const fetch = win.fetch
    let release
    let reads = 0
    let active = 0
    let peak = 0
    const hold = new Promise(resolve => { release = resolve })
    win.fetch = async (url, options) => {
      if (!String(url).includes('/atoms?')) return fetch(url, options)
      reads++
      peak = Math.max(peak, ++active)
      try {
        const first = await fetch(url, options)
        if (reads === 1) await hold
        return first
      } finally { active-- }
    }
    show('hidden'); show('visible')
    await eventually(() => reads === 1, 'first resume was not read')
    net.notes = [note(2)]
    for (let i = 0; i < 4; i++) { show('hidden'); show('visible') }
    await new Promise(resolve => setTimeout(resolve, 210))
    check(reads === 1, 'parallel resume reads')
    release()
    await eventually(async () => (await db.getAllAtoms())[0]?.id === 2, 'new return swallowed during an older snapshot')
    await new Promise(resolve => setTimeout(resolve, 210))
    check(reads === 2 && peak === 1, 'expected one trailing read, with no overlap')
    check(!net.posts.length && !net.otherWrites, 'resuming unexpectedly wrote data')
  },
  async foregroundNoChange({ sync, db, net, win }) {
    const show = visibility(win)
    net.notes = [note(3), note(1)]
    net.edges = [{ id: 2, sourceAtomId: 3, targetAtomId: 1, sourceText: 'a', targetText: 'b',
      status: 'PENDING', similarity: 0.9 }]
    sync.startSync()
    await sync.pull()
    await tick()
    let changes = 0
    win.addEventListener('aether:mirror-updated', () => changes++)
    const time = (await db.getMirror()).lastSyncAt
    show('hidden'); show('visible')
    await eventually(async () => (await db.getMirror()).lastSyncAt > time, 'no foreground confirmation')
    await tick()
    check(changes === 0, 'unchanged mirror reset the active view')
    show('hidden')
    net.edges[0].status = 'CONFIRMED'
    show('visible')
    await eventually(() => changes === 1, 'edge-only change was ignored')
    check((await db.getAllConnections())[0].status === 'CONFIRMED', 'edge missing')
    show('hidden')
    net.notes[0] = { ...note(3), version: 1, contentText: 'remote edit' }
    show('visible')
    await eventually(() => changes === 2, 'edit with the same id was ignored')
    check((await db.getAllAtoms())[0].contentText === 'remote edit', 'stale text after resume')
  },
  async foregroundStopsOnChange({ sync, db, net, win }) {
    const show = visibility(win)
    net.notes = [note(1)]
    sync.startSync()
    await sync.pull()
    await tick()
    const version = (await db.getMirror()).revision
    let reads = 0
    const original = win.fetch
    win.fetch = (url, init) => { reads++; return original(url, init) }
    show('hidden')
    Object.defineProperty(win.navigator, 'onLine', { configurable: true, value: false })
    show('visible')
    await new Promise(resolve => setTimeout(resolve, 300))
    check(!reads && (await db.getMirror()).revision === version, 'attempted an offline mirror read')
    show('hidden')
    Object.defineProperty(win.navigator, 'onLine', { configurable: true, value: true })
    net.epoch = '2'
    show('visible')
    await eventually(async () => (await db.getMirror()).changed, 'missed a library change on resume')
    check(!(await db.getAllAtoms()).length && !net.posts.length, 'changed library retained old data')
  },
  async deleteReceiptSurvivesRestart({ api, db, net, sync, win, reopen }) {
    net.notes = [note(2), note(3)]
    const server = deletingServer(net, win)
    await sync.pull()
    server.mode = 'lost'
    const [result] = await Promise.allSettled([api.deleteAtom(2, 0)])
    check(result.status === 'rejected' && server.sends.length === 1 && !!server.sends[0].key, 'keyed delete not dispatched')
    const [pending] = await db.listDeletions()
    check(pending.id === 2 && pending.operationId === server.sends[0].key && pending.version === 0 &&
      !JSON.stringify(pending).includes('contentText') && !(await db.listMutations()).length, 'missing or unsafe delete intent')
    check((await db.getAllAtoms()).map(a => a.id).join() === '3', 'deleted content visible after lost reply')
    const other = await reopen()
    const remote = deletingServer(net, other.win)
    remote.records = server.records
    net.online = true
    await other.sync.pull()
    check(!(await other.db.listDeletions()).length && !remote.sends.length && remote.queries[0] === pending.operationId,
      'restart reissued DELETE or forgot to query original key')
    check((await other.db.getAllAtoms()).length === 1, 'wrong mirror after confirmation')
  },
  async deleteReceiptCannotBeForgedByWrongShape({ api, db, net, sync, win }) {
    net.notes = [note(2)]
    const server = deletingServer(net, win)
    await sync.pull()
    server.delta = { kind: 'CREATE' }
    const [result] = await Promise.allSettled([api.deleteAtom(2, 0)])
    check(result.status === 'rejected' && (await db.listDeletions()).length === 1, 'unrelated receipt accepted')
    for (const fields of [{ kind: 'CREATE' }, { operationId: crypto.randomUUID() }, { libraryId: crypto.randomUUID() },
      { epoch: '2' }, { visible: true }, { resourceId: 3 }, { appliedVersion: 0 }, { appliedAt: 'invalid' }]) {
      server.delta = fields
      await sync.pull()
      check((await db.listDeletions()).length === 1 && server.sends.length === 1, 'mismatched deletion receipt consumed')
    }
    server.delta = {}
    await sync.pull()
    check(!(await db.listDeletions()).length && server.sends.length === 1, 'matching receipt did not resolve deletion')
  },
  async deleteIntentDoesNotRetryOrCrossLibraries({ api, db, net, sync, win }) {
    net.notes = [note(2)]
    const server = deletingServer(net, win)
    await sync.pull()
    server.mode = 'before'
    const attempts = await Promise.allSettled([api.deleteAtom(2, 0), api.deleteAtom(2, 0)])
    check(attempts.every(a => a.status === 'rejected') && server.sends.length === 1, 'duplicate delete while unresolved')
    await sync.pull()
    await sync.refreshCatalogue()
    await sync.flush()
    const [pending] = await db.listDeletions()
    check(!!pending && server.sends.length === 1 && net.notes.length === 1 && server.queries.length > 0,
      'missing receipt caused replay or intent loss')
    const lookedUp = server.queries.length
    net.epoch = '2'
    await sync.pull()
    const [wrong] = await Promise.allSettled([sync.retryDeletion(pending)])
    check(wrong.status === 'rejected' && server.sends.length === 1 && server.queries.length === lookedUp, 'delete crossed epoch')
    net.epoch = '1'
    server.support = false
    const [downgrade] = await Promise.allSettled([sync.retryDeletion(pending)])
    check(downgrade.status === 'rejected' && server.sends.length === 1, 'unkeyed fallback after downgrade')
    server.support = true
    server.mode = 'ok'
    await sync.retryDeletion(pending)
    check(server.sends.length === 2 && server.sends[1].key === server.sends[0].key &&
      !net.notes.length && !(await db.listDeletions()).length, 'explicit same-key retry failed')
    await Promise.allSettled([sync.retryDeletion(pending)])
    check(server.sends.length === 2, 'stale dialog could issue a fresh delete')
  },
  async deleteConflictAndStorageAbortAreSafe({ api, db, net, sync, win }) {
    net.notes = [{ ...note(2), version: 1 }]
    const server = deletingServer(net, win)
    await sync.pull()
    const [failed] = await Promise.allSettled([api.deleteAtom(2, 0)])
    check(failed.reason?.code === 41200 && !(await db.listDeletions()).length && net.notes.length === 1, 'conflict left a retry')
    await sync.pull()
    const put = win.IDBObjectStore.prototype.put
    win.IDBObjectStore.prototype.put = function (...args) {
      const request = put.apply(this, args)
      if (this.name === 'meta' && args[0]?.value?.operationId) this.transaction.abort()
      return request
    }
    const [aborted] = await Promise.allSettled([api.deleteAtom(2, 1)])
    check(aborted.status === 'rejected' && server.sends.length === 1 && net.notes.length === 1 &&
      (await db.getAllAtoms()).length === 1, 'DELETE sent before local intent commit')
  },
  async deleteIntentCanBeDismissedWithoutReplay({ api, db, net, sync, win }) {
    net.notes = [note(1)]
    const server = deletingServer(net, win)
    await sync.pull()
    server.mode = 'before'
    await Promise.allSettled([api.deleteAtom(1, 0)])
    const [pending] = await db.listDeletions()
    server.mode = 'ok'
    await sync.dismissDeletion(pending)
    check(server.sends.length === 1 && !(await db.listDeletions()).length && (await db.getAllAtoms()).length === 1,
      'stop tracking must only re-read the actual catalogue')
  },
  async manualConnectionChecksBothEndpoints({ api, net, sync, db, win }) {
    net.notes = [note(1), note(2), note(3)]
    await sync.pull()
    const fetch = win.fetch
    let calls = 0
    const good = { id: 4, sourceAtomId: 1, targetAtomId: 2, sourceText: 'first', targetText: 'second',
      similarity: 1, status: 'CONFIRMED', origin: 'MANUAL', createdAt: note(1).createdAt }
    let reply = good
    win.fetch = async (url, opts) => {
      if (opts?.method !== 'POST') return fetch(url, opts)
      calls++
      return response(reply)
    }
    const blocked = await Promise.allSettled([api.connectAtoms(1, 1), api.connectAtoms(-1, 2), api.connectAtoms(1, 0)])
    check(blocked.every(a => a.status === 'rejected') && !calls, 'invalid pair sent to server')
    for (const invalid of [{ sourceAtomId: 3 }, { targetAtomId: 3 }, { id: -7 }, { status: 'PENDING' },
      { origin: 'AUTO' }, { sourceText: null }, { similarity: null }]) {
      reply = { ...good, ...invalid }
      const [attempt] = await Promise.allSettled([api.connectAtoms(2, 1)])
      check(attempt.status === 'rejected' && !(await db.getAllConnections()).length, 'unrelated or malformed edge cached')
    }
    reply = good
    check((await api.connectAtoms(2, 1)).id === 4 && (await db.getAllConnections()).length === 1, 'normalized pair rejected')
  },
  async connectionStatusChecksReply({ api, net, sync, db, win }) {
    net.notes = [note(1), note(2)]
    const edge = { id: 5, sourceAtomId: 1, targetAtomId: 2, sourceText: 'first', targetText: 'second',
      similarity: 0.8, status: 'PENDING', createdAt: note(1).createdAt }
    net.edges = [edge]
    await sync.pull()
    const fetch = win.fetch
    let reply = edge
    win.fetch = async (url, opts) => opts?.method === 'PATCH' ? response(reply) : fetch(url, opts)
    for (const patch of [{ id: 7, status: 'CONFIRMED' }, { status: 'IGNORED' }]) {
      reply = { ...edge, ...patch }
      const [attempt] = await Promise.allSettled([api.updateConnectionStatus(5, 'CONFIRMED')])
      check(attempt.status === 'rejected' && (await db.getAllConnections()).length === 1 &&
        (await db.getAllConnections())[0].status === 'PENDING', 'wrong patch reply cached')
    }
    reply = { ...edge, status: 'CONFIRMED' }
    await api.updateConnectionStatus(5, 'CONFIRMED')
    check((await db.getAllConnections())[0].status === 'CONFIRMED', 'valid status change lost')
  },
  async catalogueRefreshSurvivesDisconnect({ sync, db, net, api, win }) {
    net.notes = Array.from({ length: 103 }, (_, index) => note(index + 1))
    net.edges = [{ id: 8, sourceAtomId: 1, targetAtomId: 103, sourceText: 'a', targetText: 'b',
      status: 'CONFIRMED', similarity: 0.9 }]
    await sync.pull()
    const before = await db.getMirror()
    net.notes.pop()
    net.edges = []
    let changes = 0
    win.addEventListener('aether:mirror-updated', () => changes++)
    const result = await sync.refreshCatalogue()
    check(result === 'updated' && changes === 1, 'refresh did not confirm one committed mirror')
    net.online = false
    const last = await api.listAtoms({ page: 2, size: 50 })
    check(last.totalElements === 102 && last.content.length === 2, 'offline page still includes a deleted note')
    check(!(await db.getAllConnections()).length, 'offline graph still includes a deleted endpoint')
    check((await db.getMirror()).revision > before.revision, 'mirror was not replaced')
  },
  async catalogueFailureIsExplicit({ sync, db, net }) {
    net.notes = [note(1)]
    await sync.pull()
    const before = await db.getMirror()
    net.notes = [note(2)]
    net.broken = true
    check(await sync.refreshCatalogue() === 'error', 'failed edge fetch reported a successful refresh')
    check((await db.getAllAtoms()).map(row => row.id).join() === '1', 'partial read replaced the last snapshot')
    check((await db.getMirror()).revision === before.revision, 'failed read advanced the snapshot')
    net.online = false
    check(await sync.refreshCatalogue() === 'offline', 'network failure hid the old snapshot')
    net.online = true
    net.epoch = '2'
    check(await sync.refreshCatalogue() === 'changed' && !(await db.getAllAtoms()).length, 'refresh crossed library epochs')
  },
  async catalogueRefreshLeavesUncertainDraftAlone({ sync, db, net }) {
    net.notes = [note(1), note(2)]
    await sync.pull()
    const old = await db.getMirror()
    const queued = await db.queueAtom(sample)
    const [row] = await db.listMutations()
    await db.transition(row, 'verify')
    net.notes = [note(1), note(3)]
    const first = sync.refreshCatalogue()
    const second = sync.refreshCatalogue()
    const outcomes = await Promise.all([first, second])
    check(outcomes.every(result => result === 'pending'), 'unverified data marked as fully synced')
    check(net.posts.length === 0 && net.lookups === 0, 'a read forced redelivery')
    const cached = await db.getAllAtoms()
    check(cached.length === 2 && cached.some(a => a.id === queued.id) && cached.some(a => a.id === 1),
      'refresh lost a draft or included an unconfirmed remote copy')
    check((await db.getMirror()).lastSyncAt === old.lastSyncAt && (await db.listMutations()).length === 1,
      'uncertain create changed sync time or disappeared')
  },
  async exactSelection({ api, sync, net }) {
    const prefix = 's'.repeat(40)
    net.notes = [{ ...note(1), contentText: prefix + 'first' }, { ...note(2), contentText: prefix + 'second' }]
    await sync.pull()
    check((await api.selectedAtom(2)).contentText === prefix + 'second', 'prefix used instead of id')
    net.online = false
    check((await api.selectedAtom(1)).contentText === prefix + 'first', 'scoped selection lost offline')
    net.online = true
    net.notes.pop()
    await api.selectedAtom(2).then(() => { throw new Error('stale selection resurrected') }, () => {})
    net.epoch = '2'
    await sync.pull()
    await api.selectedAtom(1).then(() => { throw new Error('selection crossed libraries') }, () => {})
  },
  async observedRemovalSurvivesOffline({ api, db, sync, net, win }) {
    net.notes = [note(1), note(2)]
    net.edges = [{ id: 7, sourceAtomId: 1, targetAtomId: 2, sourceText: sample.contentText, targetText: sample.contentText,
      similarity: 0.8, status: 'CONFIRMED' }]
    await sync.pull()
    const base = await db.getMirror()
    const previous = [...net.notes]
    const edges = [...net.edges]
    net.notes.pop()
    net.edges = []
    let changes = 0
    win.addEventListener('aether:mirror-updated', () => changes++)
    for (let i = 0; i < 2; i++) {
      await api.selectedAtom(2).then(() => { throw new Error('server confirmed missing entry still visible') }, () => {})
    }
    net.online = false
    check((await api.listAtoms({ page: 0, size: 10 })).content.map(n => n.id).join() === '1', 'deleted atom returned offline')
    check(!(await api.listConnections({ page: 0, size: 10 })).content.length, 'removed endpoint retained offline')
    check(!await db.replaceMirror(base, previous, edges), 'stale pull resurrected removed atom')
    check(changes === 1, 'removal did not invalidate exactly once')
  },
  async uncertainCreateIsNotDuplicated({ db, sync, net, win, api }) {
    await sync.pull()
    const send = win.fetch
    win.fetch = async (url, options) => {
      if (String(url).includes('/operations/')) return response(null, 503, 50000)
      const delivered = await send(url, options)
      return options?.method === 'POST' ? response(null, 503, 50000) : delivered
    }
    const original = await db.queueAtom(sample)
    await sync.flush()
    check(net.notes.length === 1 && (await db.listMutations()).length === 1, 'fixture requires an ambiguous commit')
    const list = await api.listAtoms({ page: 0, size: 10 })
    check(list.totalElements === 1 && list.content[0].id === original.id, 'unverified create visible twice')
    win.fetch = send
    await sync.pull()
    check(await db.resolveAtomId(original.id) === 100 && net.posts.length === 1, 'verification did not keep the same identity')
  },
  async staleDelete({ api, sync, net }) {
    net.notes = [note(6)]
    await sync.pull()
    const shown = (await api.listAtoms({ page: 0, size: 10 })).content[0]
    net.notes = [{ ...note(6), contentText: 'modified elsewhere', version: 1 }]
    await api.deleteAtom(shown.id, shown.version).then(
      () => { throw new Error('stale deletion succeeded') },
      error => check(error.status === 412 && error.code === 41200, 'missing version conflict'),
    )
    check(net.otherWrites === 1 && net.expectedVersion === '0' && net.notes.length === 1, 'stale deletion retried or lost version')
    const newer = (await api.listAtoms({ page: 0, size: 10 })).content[0]
    check(newer.version === 1 && newer.contentText === 'modified elsewhere', 'fresh read did not surface the edit')
    await api.deleteAtom(newer.id, newer.version)
    check(net.otherWrites === 2 && net.expectedVersion === '1' && !net.notes.length, 'fresh deletion failed')
  },
  async unsupportedDelete({ api, db, sync, net }) {
    net.notes = [note(1)]
    await sync.pull()
    for (const version of [undefined, null, -1, 0.1, '0', NaN, Number.MAX_SAFE_INTEGER + 1]) {
      await api.deleteAtom(1, version).then(() => { throw new Error('invalid version accepted') }, () => {})
    }
    net.createOnly = true
    await api.deleteAtom(1, 0).then(() => { throw new Error('unchecked legacy delete sent') }, () => {})
    check(!net.otherWrites && (await db.getAllAtoms()).length === 1, 'delete without version support touched local or remote data')
  },
  async acrossWindows({ api, sync, net, reopen }) {
    net.notes = [note(1), note(2)]
    await sync.pull()
    const other = await reopen()
    other.sync.startSync()
    await other.sync.pull()
    await tick()
    let changes = 0
    other.win.addEventListener('aether:mirror-updated', () => changes++)
    await api.deleteAtom(1, 0)
    for (let i = 0; !changes && i < 30; i++) await tick()
    check(changes > 0, 'delete did not invalidate the other window')
    net.online = false
    const local = await other.api.listAtoms({ page: 0, size: 20 })
    check(local.content.length === 1 && local.content[0].id === 2, 'deleted text reappeared in other window')
  },
  async lostDelete({ api, sync, net, win }) {
    net.notes = [note(1)]
    await sync.pull()
    let changes = 0
    win.addEventListener('aether:mirror-updated', () => changes++)
    const send = win.fetch
    win.fetch = async (url, init) => {
      const res = await send(url, init)
      if (init?.method === 'DELETE') { net.online = false; throw new win.TypeError('reply lost') }
      return res
    }
    await api.deleteAtom(1, 0).then(() => { throw new Error('unknown deletion reported as confirmed') }, () => {})
    check(changes > 0 && net.otherWrites === 1, 'uncertain delete left stale UI')
    const snapshot = await api.listAtoms({page: 0, size: 20})
    check(snapshot.content.length === 0, 'uncertain deletion kept deleted text offline')
  },
  async mismatchedCreation({ api, db, sync, net, win }) {
    await sync.pull()
    const send = win.fetch
    win.fetch = async (url, init) => {
      // Keep the receipt unavailable until the first assertion, including on a queued second pass.
      if (String(url).includes('/operations/')) return response(null, 503, 50000)
      const res = await send(url, init)
      if (init?.method === 'POST') return response({ ...note(99), contentText: 'different response' }, 201)
      return res
    }
    const local = await api.createAtom(sample)
    await sync.flush()
    check((await db.listMutations())[0]?.state === 'verify', 'unrelated server record acknowledged')
    check(await db.resolveAtomId(local.id) === null, 'invalid server ID persisted')
    win.fetch = send
    await sync.pull()
    check(await db.resolveAtomId(local.id) === 100 && net.posts.length === 1, 'receipt did not recover original')
  },
  async foreignReceipt({ db, sync, net, win }) {
    await sync.pull()
    const draft = await db.queueAtom(sample)
    const [row] = await db.listMutations()
    await db.transition(row, 'verify')
    const send = win.fetch
    for (const delta of [{ kind: 'DELETE' }, { operationId: crypto.randomUUID() }, { epoch: '2' }, { libraryId: crypto.randomUUID() },
      { appliedVersion: -1 }, { appliedAt: 'invalid' }, { resourceId: 0 }, { visible: null }]) {
      win.fetch = (url, init) => String(url).includes('/operations/')
        ? response({ operationId: row.operationId, libraryId, epoch: net.epoch, appliedAt: note(8).createdAt,
            appliedVersion: 0, resourceId: 8, visible: false, ...delta })
        : send(url, init)
      await sync.pull()
      check((await db.listMutations())[0]?.state === 'verify', 'unrelated deletion discarded the original')
      check(await db.resolveAtomId(draft.id) === null && !net.posts.length, 'verified the wrong resource')
    }
    win.fetch = send
    net.receipts.set(row.operationId, 8)
    await sync.pull()
    check(await db.resolveAtomId(draft.id) === 8 && !net.posts.length, 'valid tombstone not accepted')
  },
  async malformedReceiptDoesNotBlock({ db, sync, net, win }) {
    await sync.pull()
    const local = await db.queueAtom(sample)
    const [row] = await db.listMutations()
    await db.transition(row, 'verify')
    const send = win.fetch
    win.fetch = (url, init) => String(url).includes('/operations/')
      ? new win.Response('incomplete response', { status: 200 }) : send(url, init)
    const newer = await db.queueAtom({ ...sample, contentText: 'independent draft' })
    await sync.flush()
    const rows = await db.listMutations()
    check(rows.length === 1 && rows[0].id === row.id && rows[0].nextAttemptAt > Date.now(), 'receipt did not back off')
    check(await db.resolveAtomId(local.id) === null && await db.resolveAtomId(newer.id) === 100, 'other draft blocked')
    check(net.posts.length === 1 && net.notes[0].contentText === 'independent draft', 'unexpected write')
    win.fetch = send
    await sync.pull()
    check(net.posts.length === 2 && net.posts[1].key === row.operationId && !(await db.listMutations()).length,
      'confirmed absence should retry the original operation once')
  },
  async queueRespectsRetryAfterAcrossTabs({ db, sync, net, win, reopen }) {
    await sync.pull()
    for (let i = 0; i < 4; i++) await db.queueAtom({ ...sample, contentText: 'queued ' + i })
    const requests = []
    const original = win.fetch
    win.fetch = async (url, options) => {
      if (options?.method === 'POST') {
        requests.push(new Headers(options.headers).get('Idempotency-Key'))
        return new win.Response('slow down', { status: 429, headers: { 'Retry-After': '120' } })
      }
      return original(url, options)
    }
    const start = Date.now()
    await sync.flush()
    const pending = await db.listMutations()
    check(requests.length === 1 && pending.length === 4, 'continued draining after 429')
    check(pending[0].state === 'verify' && pending[0].nextAttemptAt >= start + 120000 &&
      pending[0].nextAttemptAt <= Date.now() + 120000 && pending.slice(1).every(row => row.state === 'ready'),
      'missing server delay or unsent drafts marked attempted')
    const peer = await reopen()
    await peer.db.queueAtom({ ...sample, contentText: 'created during backoff' })
    await peer.sync.notifyQueued()
    await peer.sync.pull()
    await sync.flush()
    check(requests.length === 1 && !net.posts.length && !net.lookups, 'another tab or recheck bypassed the cooldown')
    peer.win.Date.now = () => start + 125000
    await peer.sync.flush()
    check(net.lookups === 1 && net.posts.length === 5 && net.posts[0].key === requests[0] &&
      !(await db.listMutations()).length, 'retry did not verify before resending the original key')
  },
  async throttleOnReceiptLookup({ sync, db, net, win }) {
    await sync.pull()
    await db.queueAtom({ ...sample, contentText: 'already sent' })
    const [first] = await db.listMutations()
    await db.transition(first, 'verify')
    await db.queueAtom(sample)
    const deadline = new Date(Date.now() + 180000).toUTCString()
    const original = win.fetch
    let reads = 0
    win.fetch = async (url, options) => {
      if (String(url).includes('/operations/')) {
        reads++
        return new win.Response('delayed', { status: 503, headers: { 'Retry-After': deadline } })
      }
      return original(url, options)
    }
    await sync.flush()
    await sync.flush()
    const rows = await db.listMutations()
    check(rows[0].nextAttemptAt === Date.parse(deadline) && reads === 1 && !net.posts.length && rows.length === 2,
      'HTTP-date receipt cooldown was lost or later note escaped')
  },
  async invalidThrottleHintFallsBack({ sync, db, win, net }) {
    await sync.pull()
    await db.queueAtom(sample)
    await db.queueAtom({ ...sample, contentText: 'untouched' })
    const original = win.fetch
    let posts = 0
    win.fetch = async (url, options) => {
      if (options?.method === 'POST') {
        posts++
        return new win.Response('', { status: 429, headers: { 'Retry-After': '1e9' } })
      }
      return original(url, options)
    }
    const start = Date.now()
    await sync.flush()
    const [item] = await db.listMutations()
    check(posts === 1 && item.nextAttemptAt >= start + 5000 && item.nextAttemptAt <= Date.now() + 5000 &&
      net.notes.length === 0, 'malformed Retry-After was treated as a date, infinity or no limit')
  },
  async desktopCooldownBound({ sync, db, win }) {
    await sync.pull()
    await db.queueAtom(sample)
    await db.queueAtom({ ...sample, contentText: 'later' })
    let posts = 0
    win.aether = { invokeBackend: async command => {
      if (command.action === 'capabilities') return { status: 200, body: { code: 0, data: {
        libraryId, epoch: '1', protocolVersion: 1, features: ['atom-create-v1'],
      } } }
      if (command.action === 'createAtom') posts++
      return { status: 429, body: { code: 429 }, retryAfter: '99999999999999999999' }
    } }
    const start = Date.now()
    await sync.flush()
    const [item] = await db.listMutations()
    check(posts === 1 && item.nextAttemptAt >= start + 86400000 && item.nextAttemptAt <= Date.now() + 86400000,
      'unbounded or dropped desktop cooldown')
  },
  async proxyBackoff({ api, db, sync, net, win }) {
    await sync.pull()
    const send = win.fetch
    let failed = false
    win.fetch = async (url, init) => {
      if (!failed && init?.method === 'POST') {
        failed = true
        return new win.Response('temporarily unavailable', { status: 503 })
      }
      return send(url, init)
    }
    await api.createAtom(sample)
    await api.createAtom({ ...sample, contentText: 'second independent note' })
    await sync.flush()
    const rows = await db.listMutations()
    check(rows.length === 1 && rows[0].state === 'verify' && rows[0].nextAttemptAt > Date.now(), 'proxy error not deferred')
    check(net.notes.length === 1 && net.notes[0].contentText === 'second independent note', 'first failure blocked later draft')
  },
  async boundedGraph({ api, net, win }) {
    net.notes = Array.from({ length: 425 }, (_, i) => note(i + 1))
    let active = 0
    let peak = 0
    const send = win.fetch
    win.fetch = async (...args) => {
      active++
      peak = Math.max(peak, active)
      try { await tick(); return await send(...args) } finally { active-- }
    }
    const { atoms } = await api.loadGraph(() => true)
    check(atoms.length === 425 && peak <= 2, 'graph page fan-out or partial data')
    let reads = 0
    win.fetch = async (...args) => { reads++; return send(...args) }
    await api.loadGraph(() => reads < 2).then(() => { throw new Error('superseded graph returned data') }, () => {})
    check(reads <= 2, 'superseded graph continued fetching')
  },
  async desktopDispatch({ api, sync, win, db, net }) {
    const calls = []
    const scope = { libraryId, epoch: '1' }
    const notes = []
    win.aether = { invokeBackend: async msg => {
      calls.push(msg)
      const ok = data => ({ status: 200, body: { code: 0, data } })
      switch (msg.action) {
        case 'ping': return ok({ status: 'ok' })
        case 'capabilities': return ok({ ...scope, protocolVersion: 1, features: ['atom-create-v1'] })
        case 'atoms': return ok(page(notes))
        case 'connections': return ok(page([]))
        case 'createAtom':
          notes.push({ ...note(42), ...msg.draft })
          return { offline: true }
        case 'receipt': return ok({ ...scope, operationId: msg.operationId, visible: true, resourceId: 42,
          appliedVersion: 0, appliedAt: note(42).createdAt })
        case 'atom': return ok(notes[0])
        case 'search': return { ...ok([]), searchMode: 'text' }
        default: throw new Error('unexpected action')
      }
    } }
    await sync.pull()
    await api.createAtom(sample)
    await sync.flush()
    await sync.pull()
    let textOnly = false
    await api.searchAtoms('synthetic', 8, flag => { textOnly = flag })
    const create = calls.find(c => c.action === 'createAtom')
    const receipt = calls.find(c => c.action === 'receipt')
    check(create && create.operationId === receipt?.operationId && create.scope.libraryId === scope.libraryId &&
      create.draft.contentText === sample.contentText, 'desktop request lost scope, text or operation ID')
    check(textOnly && !net.posts.length && !(await db.listMutations()).length, 'desktop did not use the named IPC operation')
  },
  async initialPullFailure({ api, db, net, sync }) {
    net.broken = true
    await sync.pull()
    await api.createAtom(sample)
    await sync.flush()
    check(net.posts.length === 1 && !(await db.listMutations()).length, 'new create was not acknowledged')
    check((await db.getAllAtoms()).map(n => n.id).join() === '100', 'acknowledgement hidden by interrupted first pull')
    check(!(await db.getMirror()).lastSyncAt, 'partial list marked complete')
    net.online = false
    check((await api.listAtoms({ page: 0, size: 10 })).totalElements === 1, 'offline read lost acknowledged note')
  },
  async pendingOnEmptyCache({ api, db, net, sync }) {
    net.notes = [note(1)]
    net.broken = true
    await sync.pull()
    const local = await db.queueAtom({ ...sample, contentText: 'also queued' })
    const page = await api.listAtoms({ page: 0, size: 10 })
    check(page.totalElements === 2 && page.content.some(n => n.id === local.id) &&
      page.content.some(n => n.id === 1), 'waiting draft hid server list')
  },
  async lateMirror({ api, db, sync, net }) {
    net.notes = [note(1), note(2)]
    await sync.pull()
    const base = await db.getMirror()
    const old = [...net.notes]
    await api.deleteAtom(1, 0)
    check(!await db.replaceMirror(base, old, []), 'old mirror overwrote deletion')
    check((await db.getAllAtoms()).map(a => a.id).join() === '2', 'deleted atom reappeared')
  },
  async blockedStorageRead({ api, win, net }) {
    net.notes = [note(5)]
    win.indexedDB.open = () => { throw new win.DOMException('storage disabled', 'SecurityError') }
    const page = await api.listAtoms({ page: 0, size: 10 })
    check(page.content[0]?.id === 5, 'online reading requires storage')
    const saves = await Promise.allSettled([api.createAtom(sample)])
    check(saves[0].status === 'rejected' && !net.posts.length, 'unguarded create despite absent storage')
  },
  async changedSearch({ api, sync, net }) {
    await sync.pull()
    net.epoch = '2'
    await sync.pull()
    let failed = false
    try { await api.searchAtoms('no cross-library query') } catch { failed = true }
    check(failed && net.searches === 0, 'query sent to changed library')
  },
  async unicodeBoundary({ api, sync, net }) {
    await sync.pull()
    const ok = '🌱'.repeat(5000)
    await api.createAtom({ ...sample, contentText: ok })
    await sync.flush()
    let failed = false
    try { await api.createAtom({ ...sample, contentText: ok + '1' }) } catch { failed = true }
    check(failed && net.posts.length === 1 && net.posts[0].body.contentText === ok, 'incorrect UTF-16 boundary')
  },
  async blockedIndependent({ api, sync, net, db, win }) {
    await sync.pull()
    const fetch = win.fetch
    let failures = 0
    win.fetch = async (url, init) => {
      if (init?.method === 'POST' && JSON.parse(init.body).contentText === 'first') {
        failures++
        return response(null, 503, 50000)
      }
      return fetch(url, init)
    }
    await db.queueAtom({ ...sample, contentText: 'first' })
    await db.queueAtom({ ...sample, contentText: 'second' })
    await sync.flush()
    await sync.flush()
    const pending = await db.listMutations()
    check(net.notes.length === 1 && net.notes[0].contentText === 'second', 'unrelated note blocked by transient error')
    check(failures === 1 && pending.length === 1 && pending[0].nextAttemptAt > Date.now(), 'transient errors retry without backoff')
    win.fetch = fetch
    await sync.pull()
    check(net.notes.length === 2 && !(await db.listMutations()).length, 'explicit retry did not bypass delay')
  },
  async abort({ api, db, sync, net, win }) {
    await sync.pull()
    net.online = false
    const { IDBObjectStore } = win
    let interrupted = false
    const add = IDBObjectStore.prototype.add
    IDBObjectStore.prototype.add = function (...args) {
      const req = add.apply(this, args)
      if (this.name === 'outbox') { interrupted = true; this.transaction.abort() }
      return req
    }
    let failed = false
    try { await api.createAtom(sample) } catch { failed = true }
    finally { IDBObjectStore.prototype.add = add }
    check(interrupted && failed && !(await db.listMutations()).length && !(await db.getAllAtoms()).length, 'aborted transaction left data')
  },
  async lostReply({ api, db, sync, net, reopen }) {
    await sync.pull()
    net.lose = true
    const local = await api.createAtom(sample)
    await sync.flush()
    const [row] = await db.listMutations()
    check(local.id < 0 && row.payload.tempId === local.id && row.state === 'verify', 'intent not durable before acknowledgement')
    check(net.posts.length === 1 && net.posts[0].key === row.operationId && net.posts[0].libraryId === libraryId
      && net.posts[0].epoch === '1' && net.posts[0].body.contentText === sample.contentText, 'unstable key, identity or text')
    net.lose = false
    net.online = true
    const next = await reopen()
    await Promise.all([next.sync.flush(), next.sync.flush(), next.sync.flush()])
    check(net.notes.length === 1 && net.lookups >= 1 && !(await next.db.listMutations()).length, 'reopen did not resolve receipt')
    check((await next.db.getAllAtoms()).map(a => a.id).join() === '100', 'stale temporary row')
    check((await next.db.resolveAtomId(local.id)) === 100, 'lost durable mapping')
  },
  async localAckAborted({ api, db, sync, net, win, reopen }) {
    await sync.pull()
    const proto = win.IDBObjectStore.prototype
    const erase = proto.delete
    let interrupted = false
    proto.delete = function (key) {
      const result = erase.call(this, key)
      if (this.name === 'outbox') { interrupted = true; this.transaction.abort() }
      return result
    }
    const atom = await api.createAtom(sample)
    await sync.flush()
    proto.delete = erase
    check(interrupted && net.notes.length === 1 && (await db.listMutations())[0]?.state === 'verify', 'missing intent after local abort')
    check((await db.resolveAtomId(atom.id)) === null && (await db.getAllAtoms())[0]?.id === atom.id, 'partially committed mapping')
    const next = await reopen()
    await next.sync.flush()
    check(net.posts.length === 1 && net.lookups && !(await next.db.listMutations()).length, 'receipt did not resolve interrupted ack')
  },
  async deletedBeforeRetry({ api, db, sync, net }) {
    await sync.pull()
    net.lose = true
    const atom = await api.createAtom(sample)
    await sync.flush()
    net.notes.length = 0
    net.online = true
    net.lose = false
    await sync.flush()
    check(net.posts.length === 1 && !(await db.listMutations()).length && !(await db.getAllAtoms()).length, 'deleted note republished')
    check((await db.resolveAtomId(atom.id)) === 100, 'deleted receipt identity missing')
  },
  async retryAfterMissingReceipt({ api, db, sync, net, win }) {
    await sync.pull()
    let key
    const fetch = win.fetch
    win.fetch = async (url, options) => {
      if (options?.method === 'POST' && !key) {
        key = new Headers(options.headers).get('Idempotency-Key')
        net.online = false
        throw new win.TypeError('lost before send')
      }
      return fetch(url, options)
    }
    await api.createAtom(sample)
    await sync.flush()
    check(key && (await db.listMutations())[0]?.state === 'verify', 'missing durable key')
    net.online = true
    await sync.flush()
    check(net.posts.length === 1 && net.posts[0].key === key && !((await db.listMutations()).length), 'retried with a different operation')
  },
  async twoWindows({ api, db, sync, net, reopen }) {
    await sync.pull()
    net.online = false
    const other = await reopen()
    const local = await Promise.all([api.createAtom(sample), other.api.createAtom(sample)])
    await Promise.all([sync.flush(), other.sync.flush()])
    check(local[0].id !== local[1].id && (await db.listMutations()).length === 2, 'colliding local IDs')
    net.online = true
    await Promise.all([sync.flush(), other.sync.flush(), sync.flush()])
    check(net.posts.length === 2 && new Set(net.posts.map(x => x.key)).size === 2 && net.notes.length === 2, 'duplicate or lost user intent')
    check((await db.listMutations()).length === 0, 'unfinished after concurrent drain')
  },
  async unknownLibrary({ api, db, sync, net }) {
    net.online = false
    await api.createAtom(sample)
    await sync.flush()
    net.online = true
    await sync.pull()
    const rows = await db.listMutations()
    check(rows.length === 1 && rows[0].state === 'unbound' && net.posts.length === 0, 'unbound draft auto-sent')
    await sync.bindDraft(rows[0].id)
    await sync.flush()
    check(net.notes.length === 1 && !(await db.listMutations()).length, 'explicit bind failed')
  },
  async changedEpoch({ api, db, sync, net }) {
    await sync.pull()
    net.online = false
    await api.createAtom(sample)
    await sync.flush()
    net.online = true
    net.epoch = '2'
    await sync.flush()
    check(!net.posts.length && (await db.listMutations()).length === 1, 'sent draft to restored library')
    net.epoch = '1'
    await sync.flush()
    check(net.notes.length === 1, 'original library did not recover')
  },
  async legacy({ api, db, sync, net }) {
    await sync.pull()
    await sync.flush()
    const rows = await db.listMutations()
    check(!net.posts.length && !net.otherWrites && rows.length === 3, 'v1 or orphan replayed / lost')
    check(rows.every(r => r.state === 'legacy'), 'unidentified history not isolated')
    const fresh = await api.createAtom(sample)
    check(![-1, -2].includes(fresh.id), 'temp id reused on migration')
    await sync.flush()
    check((await db.listMutations()).length === 3 && net.posts.length === 1, 'legacy entry blocked fresh work')
  },
  async failedPull({ db, sync, net }) {
    net.notes = [note(1)]
    await sync.pull()
    net.notes = [note(2)]
    net.broken = true
    await sync.pull()
    check((await db.getAllAtoms()).map(a => a.id).join() === '1', 'partial mirror replaced verified data')
  },
  async deleteEdges({ api, db, sync, net }) {
    net.notes = [note(1), note(2), note(3)]
    net.edges = [[1, 2], [2, 3], [1, 3]].map(([sourceAtomId, targetAtomId], index) => ({
      id: index + 1, sourceAtomId, targetAtomId, reason: 'old body', origin: 'AUTO',
      sourceText: 'left', targetText: 'right', status: 'PENDING', similarity: 0.8, createdAt: note(1).createdAt,
    }))
    await sync.pull()
    await api.deleteAtom(2, 0)
    net.online = false
    const edges = await db.getAllConnections()
    check(edges.length === 1 && edges[0].id === 3 && !edges[0].reason.includes('old body'), 'deleted endpoint or prior reason remained')
    check((await db.getAllAtoms()).length === 2, 'deleted atom cached')
    check((await api.listAtomConnections(1, { page: 0, size: 10 })).totalElements === 1, 'offline neighborhood mismatch')
  },
  async negativeIds({ api, net }) {
    await Promise.allSettled([api.deleteAtom(-8, 0), api.connectAtoms(-1, 9), api.updateConnectionStatus(-3, 'IGNORED')])
    check(!net.otherWrites, 'negative id crossed network boundary')
  },
  async rejected({ api, sync, net, db }) {
    await sync.pull()
    net.conflict = true
    await api.createAtom(sample)
    await sync.flush()
    await sync.flush()
    const [item] = await db.listMutations()
    check(net.posts.length === 1 && item?.state === 'rejected' && item.payload.contentText === sample.contentText, 'rejected item dropped or resent')
    net.conflict = false
    await api.createAtom({ ...sample, contentText: 'second' })
    await sync.flush()
    check(net.notes.length === 1 && (await db.listMutations()).length === 1, 'permanent conflict blocked next entry')
  },
  async noLegacyDowngrade({ api, sync, net, db }) {
    await sync.pull()
    net.legacy = true
    await api.createAtom(sample)
    await sync.flush()
    check(!net.posts.length && (await db.listMutations()).length === 1, 'unsafe fallback to unprotected POST')
  },
  async validation({ api, net, db }) {
    const attempts = await Promise.allSettled(['', '  ', 'a'.repeat(10001)].map(contentText => api.createAtom({ ...sample, contentText })))
    check(attempts.every(a => a.status === 'rejected') && !net.posts.length && !(await db.listMutations()).length, 'invalid payload accepted')
  },
}

export async function run() {
  const results = []
  for (const [name, test] of Object.entries(cases)) {
    const dbName = 'aether-offline-test-' + crypto.randomUUID()
    const frames = []
    const net = service()
    const reopen = async () => {
      const frame = document.createElement('iframe')
      frame.hidden = true
      document.body.append(frame)
      frames.push(frame)
      const win = frame.contentWindow
      const open = win.indexedDB.open.bind(win.indexedDB)
      win.indexedDB.open = (_name, version) => open(dbName, version)
      win.fetch = async (...args) => {
        try { return await net.fetch(...args) } catch (e) { throw new win.TypeError(e.message) }
      }
      const loader = win.Function('url', 'return import(url)')
      const [api, db, sync] = await Promise.all(['api', 'localdb', 'sync'].map(key =>
        loader(new URL('../src/' + key + '.ts', import.meta.url).href)))
      return { api, db, sync, win }
    }
    try {
      if (name === 'legacy') await seedV1(dbName)
      const env = await reopen()
      await test({ ...env, net, reopen })
      results.push('PASS ' + name)
    } catch (error) {
      results.push('FAIL ' + name + ' ' + String(error))
    } finally {
      frames.forEach(frame => frame.remove())
      indexedDB.deleteDatabase(dbName)
    }
  }
  return results
}
