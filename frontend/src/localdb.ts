import type { AtomResponse, ConnectionResponse, ConnectionStatus, ContentType } from './types'

const DB_NAME = 'aether-local'
const DB_VERSION = 2
const stores = ['atoms', 'connections', 'outbox', 'meta']

export type Library = { libraryId: string; epoch: string }
// Body-free, scoped record for a DELETE already authorized while online.
// It must never enter the automatic create/replay queue.
export type PendingDelete = { id: number; version: number; library: Library; operationId: string }
export type Draft = { contentText: string; contentType: ContentType }
type Creation = { kind: 'CREATE_ATOM'; payload: Draft & { tempId: number } }
type Legacy =
  | Creation
  | { kind: 'DELETE_ATOM'; payload: { id: number } }
  | { kind: 'CONNECT_ATOMS'; payload: { tempConnectionId: number; sourceAtomId: number; targetAtomId: number } }
  | { kind: 'UPDATE_CONNECTION_STATUS'; payload: { id: number; status: ConnectionStatus } }

export type Pending = Creation & {
  id: number
  createdAt: number
  operationId: string
  library: Library | null
  state: 'unbound' | 'ready' | 'verify' | 'rejected'
  errorCode?: number
  attempts?: number
  nextAttemptAt?: number
  throttled?: boolean
}
export type LocalMutation = Pending | (Legacy & { id: number; createdAt: number; state: 'legacy' })
export type Mirror = { library: Library | null; changed: boolean; lastSyncAt: number | null; revision: number; catalogueRevision?: string; requiresDeleteReceipt?: boolean }
type Stores = { atoms: IDBObjectStore; connections: IDBObjectStore; outbox: IDBObjectStore; meta: IDBObjectStore }

export function sameLibrary(a: Library | null, b: Library | null): boolean {
  return !!a && !!b && a.libraryId === b.libraryId && a.epoch === b.epoch
}

let dbPromise: Promise<IDBDatabase> | undefined

function upgrade(db: IDBDatabase, tx: IDBTransaction, old: number) {
  if (old === 0) {
    db.createObjectStore('atoms', { keyPath: 'id' })
    db.createObjectStore('connections', { keyPath: 'id' })
    db.createObjectStore('outbox', { keyPath: 'id', autoIncrement: true })
    db.createObjectStore('meta', { keyPath: 'key' })
    return
  }

  // V1 sent requests before saving any stable identity. Never infer whether they committed.
  const outbox = tx.objectStore('outbox')
  const rows = outbox.getAll()
  rows.onsuccess = () => {
    const queued = new Set<number>()
    for (const row of rows.result) {
      outbox.put({ ...row, state: 'legacy' })
      if (row.kind === 'CREATE_ATOM') queued.add(row.payload.tempId)
    }
    const cursor = tx.objectStore('atoms').openCursor(IDBKeyRange.upperBound(0, true))
    cursor.onsuccess = () => {
      const current = cursor.result
      if (!current) {
        tx.objectStore('meta').put({ key: 'tempSequence', value: [...queued].reduce((low, id) => Math.min(low, id), 0) })
        return
      }
      const atom = current.value as AtomResponse
      if (!queued.has(atom.id)) {
        outbox.add({
          kind: 'CREATE_ATOM', state: 'legacy', createdAt: Date.parse(atom.createdAt) || 0,
          payload: { contentText: atom.contentText, contentType: atom.contentType, tempId: atom.id },
        })
        queued.add(atom.id)
      }
      current.continue()
    }
  }
}

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise
  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION)
    let blocked = false
    req.onupgradeneeded = (event) => upgrade(req.result, req.transaction!, event.oldVersion)
    req.onsuccess = () => {
      const db = req.result
      if (blocked) { db.close(); return }
      db.onversionchange = () => { db.close(); dbPromise = undefined }
      db.onclose = () => { dbPromise = undefined }
      resolve(db)
    }
    req.onblocked = () => {
      blocked = true
      reject(new Error('请关闭其他旧版窗口，再重试本地保存'))
    }
    req.onerror = () => reject(req.error)
  }).catch((error) => {
    dbPromise = undefined
    throw error
  })
  return dbPromise
}

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

// Only await IDB requests inside the callback. Requests can succeed before quota or commit fails.
async function transact<T>(mode: IDBTransactionMode, run: (s: Stores) => Promise<T>): Promise<T> {
  const db = await openDb()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(stores, mode)
    const handles = {
      atoms: tx.objectStore('atoms'), connections: tx.objectStore('connections'),
      outbox: tx.objectStore('outbox'), meta: tx.objectStore('meta'),
    }
    let result: T
    let failure: unknown
    tx.oncomplete = () => resolve(result)
    tx.onabort = () => reject(failure ?? tx.error ?? new Error('Local transaction aborted'))
    run(handles).then(value => { result = value }).catch(error => {
      failure = error
      try { tx.abort() } catch { reject(error) }
    })
  })
}

async function mirror(meta: IDBObjectStore): Promise<Mirror> {
  return (await request(meta.get('mirror')))?.value ??
    { library: null, changed: false, lastSyncAt: null, revision: 0 }
}

// The revision is only valid for a complete server snapshot. An individual
// acknowledgement, cache update, local removal or epoch change invalidates it.
function saveMirror(meta: IDBObjectStore, current: Mirror, catalogueRevision?: string) {
  meta.put({ key: 'mirror', value: { ...current, revision: current.revision + 1, catalogueRevision } })
}

export const getMirror = () => transact('readonly', ({ meta }) => mirror(meta))
export const listMutations = (): Promise<LocalMutation[]> =>
  transact('readonly', ({ outbox }) => request(outbox.getAll()))

export async function observeLibrary(library: Library, supportsDeleteReceipt = false): Promise<Mirror> {
  return transact('readwrite', async ({ meta }) => {
    const current = await mirror(meta)
    const changed = current.library !== null && !sameLibrary(current.library, library)
    // A later connection to a less capable server must not silently remove
    // a previously observed guarantee, even after re-opening the window.
    const upgraded = !changed && supportsDeleteReceipt && !current.requiresDeleteReceipt
    if (!current.library || current.changed !== changed || upgraded) {
      current.library ??= library
      current.changed = changed
      if (upgraded) current.requiresDeleteReceipt = true
      saveMirror(meta, current)
      current.revision++
    }
    return current
  })
}

export async function queueAtom(draft: Draft): Promise<AtomResponse> {
  if (!draft.contentText.trim() || draft.contentText.length > 10000 ||
      !['TEXT', 'MARKDOWN', 'IMAGE_URL'].includes(draft.contentType)) {
    throw new Error('请检查内容类型，正文须在 1 到 10000 字符之间')
  }
  const operationId = crypto.randomUUID()
  return transact('readwrite', async ({ meta, atoms, outbox }) => {
    const current = await mirror(meta)
    const library = current.changed ? null : current.library
    const tempId = ((await request(meta.get('tempSequence')))?.value ?? 0) - 1
    if (!Number.isSafeInteger(tempId) || tempId >= 0) throw new Error('Invalid local sequence')
    const createdAt = Date.now()
    const now = new Date(createdAt).toISOString()
    const atom = { ...draft, id: tempId, version: 0, createdAt: now, updatedAt: now }
    meta.put({ key: 'tempSequence', value: tempId })
    atoms.add(atom)
    await request(outbox.add({
      kind: 'CREATE_ATOM', createdAt, payload: { ...draft, tempId }, operationId,
      state: library ? 'ready' : 'unbound', library,
    }))
    return atom
  })
}

export async function bindLocalDraft(id: number, library: Library) {
  return transact('readwrite', async ({ meta, outbox }) => {
    const current = await mirror(meta)
    const row = await request(outbox.get(id)) as LocalMutation | undefined
    if (current.changed || !sameLibrary(current.library, library) || row?.state !== 'unbound') {
      throw new Error('请重新核对草稿和知识库')
    }
    outbox.put({ ...row, state: 'ready', library })
  })
}

// Persist "verify" before the first POST. A crash at any later boundary resumes with a receipt lookup.
export async function transition(row: Pending, state: 'verify' | 'rejected', errorCode?: number) {
  return transact('readwrite', async ({ outbox, meta }) => {
    const current = await mirror(meta)
    const saved = await request(outbox.get(row.id)) as LocalMutation | undefined
    if (current.changed || !sameLibrary(current.library, row.library) || !saved ||
        saved.state === 'legacy' || saved.state === 'rejected' || saved.operationId !== row.operationId) return false
    outbox.put({ ...saved, state, errorCode, nextAttemptAt: undefined, throttled: undefined })
    return true
  })
}

export async function deferDelivery(row: Pending, code?: number, retryAt?: number) {
  return transact('readwrite', async ({ outbox, meta }) => {
    const current = await mirror(meta)
    const saved = await request(outbox.get(row.id)) as LocalMutation | undefined
    if (current.changed || !sameLibrary(current.library, row.library) || saved?.state !== 'verify' ||
        saved.operationId !== row.operationId) return
    const attempts = Math.min((saved.attempts ?? 0) + 1, 7)
    const delay = Math.min(300000, 5000 * 2 ** (attempts - 1))
    const nextAttemptAt = Math.max(saved.nextAttemptAt ?? 0, Date.now() + delay, retryAt ?? 0)
    const throttled = saved.throttled || code === 429 || (code === 503 && retryAt !== undefined)
    outbox.put({ ...saved, attempts, nextAttemptAt, throttled, errorCode: code })
    return throttled
  })
}

export async function acknowledge(row: Pending, resourceId: number, atom: AtomResponse | null) {
  if (!Number.isSafeInteger(resourceId) || resourceId <= 0 || (atom && atom.id !== resourceId)) {
    throw new Error('Invalid server identity')
  }
  return transact('readwrite', async ({ outbox, atoms, meta, connections }) => {
    const current = await mirror(meta)
    const saved = await request(outbox.get(row.id)) as LocalMutation | undefined
    if (current.changed || !sameLibrary(current.library, row.library) || saved?.state !== 'verify' ||
        saved.operationId !== row.operationId) return false
    const { tempId } = saved.payload
    meta.put({ key: 'atom:' + tempId, value: { library: row.library, resourceId, operationId: row.operationId } })
    atoms.delete(tempId)
    if (atom) {
      atoms.put(atom)
      if (!current.lastSyncAt) meta.put({ key: 'ack:' + resourceId, value: row.library })
    }
    else await purgeAtom(atoms, connections, resourceId)
    outbox.delete(row.id)
    saveMirror(meta, current)
    return true
  })
}

export async function resolveAtomId(id: number, expected?: Library): Promise<number | null> {
  if (id > 0) return id
  return transact('readonly', async ({ meta }) => {
    const current = await mirror(meta)
    if (expected && !sameLibrary(expected, current.library)) return null
    const value = (await request(meta.get('atom:' + id)))?.value
    return !current.changed && value && sameLibrary(current.library, value.library) ? value.resourceId : null
  })
}

export function safeConnection(edge: ConnectionResponse): ConnectionResponse {
  return { ...edge, reason: edge.origin === 'MANUAL' ? '手动建立连接' : '内容语义相近，疑似相关' }
}

async function deletionRows(meta: IDBObjectStore): Promise<PendingDelete[]> {
  const rows = await request(meta.getAll(IDBKeyRange.bound('delete:', 'delete;')))
  return rows.map(row => row.value)
}

export function listDeletions() {
  return transact('readonly', async ({ meta }) => {
    const current = await mirror(meta)
    if (current.changed) return []
    return (await deletionRows(meta)).filter(row => sameLibrary(row.library, current.library))
  })
}

// On return to an open page, avoid replacing the rows and resetting the user's
// view when the complete cached data is unchanged. Order from the server may differ.
async function unchangedRows<T extends { id: number }>(store: IDBObjectStore, incoming: T[]) {
  const positiveIds = IDBKeyRange.lowerBound(1)
  if (await request(store.count(positiveIds)) !== incoming.length) return false
  const byId = new Map(incoming.map(row => [row.id, row]))
  if (byId.size !== incoming.length) return false
  const previous = await request(store.getAll(positiveIds)) as T[]
  return previous.every(row => JSON.stringify(row) === JSON.stringify(byId.get(row.id)))
}

export async function replaceMirror(base: Mirror, notes: AtomResponse[], edges: ConnectionResponse[], compare = false, catalogueRevision?: string) {
  const ids = new Set(notes.map(a => a.id))
  if (ids.size !== notes.length || notes.some(a => !Number.isSafeInteger(a.id) || a.id <= 0)) {
    throw new Error('Invalid atom mirror')
  }
  return transact('readwrite', async ({ meta, atoms, connections, outbox }) => {
    const current = await mirror(meta)
    if (current.changed || !sameLibrary(current.library, base.library) || current.revision !== base.revision) return false
    const rows = await request(outbox.getAll()) as LocalMutation[]
    const deletions = await deletionRows(meta)
    // A read may race a deletion with a lost response. Keep it out of the
    // offline copy until acknowledged or explicitly released by the user.
    for (const row of deletions) ids.delete(row.id)
    const uncertain = rows.some(row => row.state === 'verify')
    // A new remote ID could be the server copy of any unconfirmed intent. Don't guess
    // from the text. Keep known IDs current (including removals) until lookup succeeds.
    if (uncertain) {
      const known = new Set(await request(atoms.getAllKeys(IDBKeyRange.lowerBound(1))))
      for (const id of ids) if (!known.has(id)) ids.delete(id)
    } else {
      meta.delete(IDBKeyRange.bound('ack:', 'ack;'))
    }
    if (compare && current.lastSyncAt && !uncertain && !deletions.length &&
        await unchangedRows(atoms, notes) && await unchangedRows(connections, edges.map(safeConnection))) {
      saveMirror(meta, { ...current, lastSyncAt: Date.now() }, catalogueRevision)
      return 'unchanged' as const
    }
    // Keep every negative key, including work accepted in another window while fetching.
    atoms.delete(IDBKeyRange.lowerBound(0))
    connections.clear()
    for (const atom of notes) if (ids.has(atom.id)) atoms.put(atom)
    for (const edge of edges) {
      if (ids.has(edge.sourceAtomId) && ids.has(edge.targetAtomId)) connections.put(safeConnection(edge))
    }
    const partial = uncertain || deletions.length > 0
    saveMirror(meta, { ...current, lastSyncAt: partial ? current.lastSyncAt : Date.now() },
      partial ? undefined : catalogueRevision)
    return true
  })
}

async function visibleAtoms({ atoms, meta }: Stores, current: Mirror, rows: LocalMutation[]) {
  const visible = new Set(rows.flatMap(row => (row.state === 'ready' || row.state === 'verify') &&
    sameLibrary(row.library, current.library) ? [row.payload.tempId] : []))
  const all = await request(atoms.getAll()) as AtomResponse[]
  // Before the first complete pull, show only rows confirmed for this library.
  // In particular, never expose unscoped positive IDs left over from v1.
  const acknowledged = new Set<number>()
  if (current.library && !current.lastSyncAt) {
    const entries = await request(meta.getAll(IDBKeyRange.bound('ack:', 'ack;')))
    for (const entry of entries) {
      if (sameLibrary(entry.value, current.library)) acknowledged.add(Number(entry.key.slice(4)))
    }
  }
  return all.filter(a => a.id < 0 ? visible.has(a.id) : !!current.library && (!!current.lastSyncAt || acknowledged.has(a.id)))
    .sort((a, b) => a.id < 0 || b.id < 0 ? a.id - b.id : b.id - a.id)
}

async function visibleEdges({ connections }: Stores, current: Mirror) {
  if (current.changed || !current.lastSyncAt) return []
  const rows = await request(connections.getAll()) as ConnectionResponse[]
  return rows.map(safeConnection).sort((a, b) => b.similarity - a.similarity || b.id - a.id)
}

export async function getAllAtoms(): Promise<AtomResponse[]> {
  return transact('readonly', async stores => {
    const current = await mirror(stores.meta)
    if (current.changed) return []
    return visibleAtoms(stores, current, await request(stores.outbox.getAll()))
  })
}

// Read the offset-affecting drafts and the visible rows in the same transaction.
// A server-only page never needs a full scan of the local notes.
export function atomSnapshot(library: Library, offline = false) {
  return transact('readonly', async stores => {
    const current = await mirror(stores.meta)
    if (current.changed || !sameLibrary(library, current.library)) throw new Error('知识库已变更，请重新打开页面')
    const rows = await request(stores.outbox.getAll()) as LocalMutation[]
    const active = rows.filter(row => row.state === 'ready' || row.state === 'verify')
    const local = offline || active.some(row => row.state === 'verify') || !!(active.length && current.lastSyncAt) ||
      (await deletionRows(stores.meta)).length > 0
    const atoms = local || active.length ? await visibleAtoms(stores, current, rows) : []
    const drafts = atoms.filter(atom => atom.id < 0)
    const offsets = drafts.map(atom => atom.id).join(',')
    const key = (current.catalogueRevision ?? 'local-' + current.revision) + '/' + offsets
    return { local, key, revision: current.revision, atoms, drafts, offsets, complete: !!current.lastSyncAt }
  })
}

export async function getAllConnections(expected?: Library): Promise<ConnectionResponse[]> {
  return transact('readonly', async stores => {
    const current = await mirror(stores.meta)
    if (expected) {
      if (current.changed || !sameLibrary(expected, current.library)) throw new Error('知识库已变更，请重新打开页面')
      if (!current.lastSyncAt) throw new Error('尚无可用的离线连接')
    }
    return visibleEdges(stores, current)
  })
}

// Read both streams and their visibility rules in one transaction. A pending
// operation can mask either an endpoint or a server copy of a local draft.
export function graphSnapshot(library: Library, revision?: string, mode: 'lookup' | 'offline' | 'finish' = 'lookup') {
  return transact('readonly', async stores => {
    const current = await mirror(stores.meta)
    if (current.changed || !sameLibrary(library, current.library)) throw new Error('知识库已变更，请重新打开页面')
    const rows = await request(stores.outbox.getAll()) as LocalMutation[]
    const pending = rows.some(row => row.state === 'verify') || (await deletionRows(stores.meta)).length > 0
    const matches = current.lastSyncAt && revision !== undefined && revision === current.catalogueRevision
    if (mode !== 'offline' && !pending && !matches) {
      if (mode === 'lookup') return { drafts: [] }
      // Only unsent drafts may be prepended to an online snapshot.
      const drafts = rows.flatMap(row => row.state === 'ready' && sameLibrary(row.library, library)
        ? [row.payload.tempId] : [])
      const values: AtomResponse[] = await Promise.all(drafts.map(id => request(stores.atoms.get(id))))
      if (values.some(draft => !draft || draft.id >= 0)) throw new Error('请先核对本地草稿')
      return { drafts: values.sort((a, b) => a.id - b.id) }
    }
    const atoms = await visibleAtoms(stores, current, rows)
    if (!current.lastSyncAt && !atoms.length && !pending) throw new Error('尚无可用的离线图谱')
    const connections = await visibleEdges(stores, current)
    return { graph: { atoms, connections } }
  })
}

async function purgeAtom(atoms: IDBObjectStore, connections: IDBObjectStore, id: number) {
  atoms.delete(id)
  const edges = await request(connections.getAll()) as ConnectionResponse[]
  for (const edge of edges) {
    if (edge.sourceAtomId === id || edge.targetAtomId === id) connections.delete(edge.id)
  }
}

export async function beginDeletion(id: number, version: number, library: Library): Promise<PendingDelete> {
  const row = { id, version, library, operationId: crypto.randomUUID() }
  await invalidateAtom(id, library, row)
  return row
}

export async function finishDeletion(row: PendingDelete) {
  return transact('readwrite', async ({ meta, atoms, connections }) => {
    const current = await mirror(meta)
    if (current.changed || !sameLibrary(current.library, row.library)) throw new Error('知识库已变更')
    const key = 'delete:' + row.id
    const pending: PendingDelete | undefined = (await request(meta.get(key)))?.value
    if (!pending || pending.operationId !== row.operationId || pending.version !== row.version ||
        !sameLibrary(pending.library, row.library)) return false
    meta.delete(key)
    await purgeAtom(atoms, connections, row.id)
    meta.delete('ack:' + row.id)
    saveMirror(meta, current)
    return true
  })
}

export async function invalidateAtom(id: number, library: Library, deletion?: PendingDelete) {
  return transact('readwrite', async ({ meta, atoms, connections }) => {
    const current = await mirror(meta)
    if (current.changed || !sameLibrary(current.library, library)) throw new Error('知识库已变更')
    if (deletion) {
      const key = 'delete:' + id
      if (await request(meta.getKey(key)) !== undefined) throw new Error('删除结果待核对')
      meta.put({ key, value: deletion })
    }
    const existed = await request(atoms.getKey(id)) !== undefined
    await purgeAtom(atoms, connections, id)
    meta.delete('ack:' + id)
    saveMirror(meta, current)
    return existed
  })
}

export async function cacheConnection(edge: ConnectionResponse, library: Library) {
  return transact('readwrite', async ({ meta, atoms, connections }) => {
    const current = await mirror(meta)
    if (current.changed || !sameLibrary(current.library, library)) return 'changed' as const
    if (!await request(atoms.getKey(edge.sourceAtomId)) || !await request(atoms.getKey(edge.targetAtomId))) {
      return 'missing' as const
    }
    connections.put(safeConnection(edge))
    saveMirror(meta, current)
    // transact resolves only after the edge and revision have both committed.
    // An incomplete mirror cannot certify what was visible in the current view.
    return current.lastSyncAt ? 'committed' as const : 'incomplete' as const
  })
}
