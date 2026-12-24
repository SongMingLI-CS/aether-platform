import {
  acknowledge, beginDeletion, bindLocalDraft, cacheConnection, deferDelivery, finishDeletion, getMirror, invalidateAtom,
  listDeletions, listMutations, observeLibrary, replaceMirror, type PendingDelete,
  sameLibrary, transition, type Library, type LocalMutation, type Mirror, type Pending,
} from './localdb'
import {
  ApiError, browserOffline, InvalidResponse, VersionCheckUnavailable, createAtomRaw, currentAtom, deleteAtomRaw,
  deleteWithReceipt, deletionConfirmed, fetchMirror, isOfflineError, readCapabilities, receipt,
} from './transport'
import type { ConnectionResponse } from './types'

export interface SyncSnapshot {
  status: 'idle' | 'syncing' | 'offline' | 'error' | 'changed'
  pending: number
  lastSyncAt: number | null
  items: LocalMutation[]
  deletions: PendingDelete[]
  library: Library | null
}

type Listener = (snapshot: SyncSnapshot) => void

let channel: BroadcastChannel | undefined
let libraryChanged = false
// Unknown is distinct from a backend that explicitly lacks revision support.
let versionedCatalogue: boolean | undefined
let probeFailures = 0
let nextProbeAt = 0
let started = false
let running: Promise<void> | undefined
let requestedPull = false
let requestedPass = false
let snapshot: SyncSnapshot = { status: 'idle', pending: 0, lastSyncAt: null, items: [], deletions: [], library: null }
const listeners = new Set<Listener>()

export function currentLibrary() {
  return { library: snapshot.library, changed: libraryChanged }
}

// Notify peers without sending note contents, IDs or drafts. Receiving a signal
// reads this origin's committed IndexedDB state and never starts another pull.
function mirrorChannel() {
  if (!channel && typeof BroadcastChannel !== 'undefined') {
    try { channel = new BroadcastChannel('aether-mirror-v2') } catch { /* storage partitioned */ }
  }
  return channel
}

// Only a signal created after the local cache check may bypass a full reset.
// Cross-window refreshes and ordinary DOM events never carry that authority.
const connectionEvents = new WeakSet<Event>()
export const isConnectionUpdate = (event: Event) => connectionEvents.has(event)

function broadcast(local: boolean, connectionsOnly = false) {
  if (local) {
    const event = connectionsOnly
      ? new CustomEvent('aether:mirror-updated', { detail: 'connections' })
      : new Event('aether:mirror-updated')
    if (connectionsOnly) connectionEvents.add(event)
    try { window.dispatchEvent(event) } finally { connectionEvents.delete(event) }
  }
  try { mirrorChannel()?.postMessage('refresh') } catch { /* optional cross-tab refresh */ }
}

export function notifyMirror(local = true) {
  broadcast(local)
}

function emit(patch: Partial<SyncSnapshot>) {
  snapshot = { ...snapshot, ...patch }
  listeners.forEach(listener => listener(snapshot))
}

export function subscribe(listener: Listener): () => void {
  listeners.add(listener)
  listener(snapshot)
  return () => { listeners.delete(listener) }
}

async function refresh(status: SyncSnapshot['status']) {
  const [mirror, items, deletions] = await Promise.all([accessMirror(), listMutations(), listDeletions()])
  libraryChanged = mirror.changed
  emit({
    status: mirror.changed ? 'changed' : status === 'changed' ? 'idle' : status,
    lastSyncAt: mirror.lastSyncAt, pending: items.length + deletions.length, items, deletions, library: mirror.library,
  })
}

async function exclusive<T>(fn: () => Promise<T>): Promise<T> {
  // The unique receipt and local revision checks remain authoritative without Web Locks.
  if (navigator.locks) return navigator.locks.request('aether-sync-v2', fn)
  return fn()
}

async function inspectLibrary(requireVersion = false) {
  const caps = await readCapabilities(requireVersion)
  versionedCatalogue = caps.catalogueRevision !== undefined
  const { library } = caps
  const mirror = await observeLibrary(library, caps.supportsDeleteReceipt)
  libraryChanged = mirror.changed
  if (mirror.changed) {
    const firstNotice = snapshot.status !== 'changed'
    emit({ status: 'changed', library: mirror.library })
    if (firstNotice) notifyMirror()
    throw new Error('知识库或恢复代次已变更，请返回原库核对')
  }
  return caps
}

// A window can display IDs from exactly one library and epoch. A later IDB
// replacement must not authorize an old confirmation dialog in a new library.
let displayed: Library | null | undefined
let opening: Promise<{ caps: Capabilities; mirror: Mirror }> | undefined
let storageUnavailable = false
let scopeMismatch = false

export function existingIdRestriction() {
  if (displayed === null) return 'unscoped'
  if (storageUnavailable) return 'storage'
  if (scopeMismatch || libraryChanged) return 'changed'
  return null
}

// A previously scoped view can resume on the same store. A window which
// displayed unscoped IDs stays read-only until the user reopens it.
async function accessMirror() {
  const mirror = await getMirror().catch(error => {
    if (!storageUnavailable) {
      storageUnavailable = true
      emit({})
    }
    throw error
  })
  const mismatch = mirror.changed || (!!displayed && !sameLibrary(displayed, mirror.library))
  if (storageUnavailable || scopeMismatch !== mismatch) {
    storageUnavailable = false
    scopeMismatch = mismatch
    emit({})
  }
  return mirror
}

export async function saveConnection(edge: ConnectionResponse, library: Library) {
  let verified = false
  try {
    const result = await cacheConnection(edge, library)
    if (result === 'changed') {
      scopeMismatch = true
      emit({})
      throw new Error('知识库已变更，请核对同步详情')
    }
    verified = result === 'committed' && !!displayed && sameLibrary(displayed, library) && !existingIdRestriction()
  } finally {
    // The server already accepted this operation. An uncertain cache update
    // must invalidate every view, including a new tab in the same window.
    broadcast(true, verified)
  }
}

export async function readScope() {
  let initial: Capabilities | undefined
  let mirror = await accessMirror().catch(() => null)
  if (mirror?.changed || (!mirror && libraryChanged)) throw new Error('知识库已变更，请核对同步详情')
  if (mirror && !mirror.library) {
    // Coalesce simultaneous first reads. The graph can reuse this handshake
    // as the opening revision for its two scoped page streams.
    opening ??= inspectLibrary().then(async caps => ({ caps, mirror: await accessMirror() }))
      .finally(() => { opening = undefined })
    const result = await opening
    mirror = result.mirror
    initial = result.caps
    if (!mirror.library || mirror.changed) throw new Error('请先核对知识库')
  }
  const library = mirror?.library ?? displayed ?? snapshot.library
  if (displayed === undefined) {
    displayed = library
    if (displayed === null) emit({})
  }
  if (displayed && !sameLibrary(displayed, library)) throw new Error('知识库已变更，请重新打开页面')
  return { mirror, library, initial, versioned: versionedCatalogue }
}

export function withLibrary<T>(fn: (library: Library, supportsDeleteReceipt: boolean) => Promise<T>, options?: { requireVersion: boolean }): Promise<T> {
  return exclusive(async () => {
    if (browserOffline()) throw new Error('此操作需要联网确认')
    // A mutation of an existing ID cannot be the first identity observation.
    // null denotes an unscoped, read-only window opened without durable storage.
    const before = options?.requireVersion ? await accessMirror() : undefined
    if (before && (!before.library || displayed === null ||
        (displayed && !sameLibrary(before.library, displayed)))) throw new Error('请重新打开页面核对知识库')
    const caps = await inspectLibrary(options?.requireVersion)
    if (before && !sameLibrary(before.library, caps.library)) throw new Error('知识库已变更，请核对同步详情')
    return fn(caps.library, caps.supportsDeleteReceipt)
  })
}

export async function bindDraft(id: number) {
  await withLibrary(library => bindLocalDraft(id, library))
  await flush()
}

async function recover(row: Pending, library: Library) {
  const result = await receipt(row, library)
  if (!result) return false
  const atom = result.visible ? await currentAtom(result.resourceId, library).catch(error => {
    if (error instanceof ApiError && error.code === 40400 && error.status === 404) {
      throw new InvalidResponse('原子状态已变更，请重新核对回执')
    }
    throw error
  }) : null
  if (atom && (atom.contentText !== row.payload.contentText || atom.contentType !== row.payload.contentType))
    throw new InvalidResponse('回执对应的内容与原稿不一致，请保留原稿并核对')
  await acknowledge(row, result.resourceId, atom)
  return true
}

async function deliver(row: Pending, library: Library) {
  if (!sameLibrary(row.library, library)) throw new Error('知识库身份不符')
  try {
    if (row.state === 'verify' && await recover(row, library)) return
    if (!await transition(row, 'verify')) return
    try {
      const atom = await createAtomRaw(row.payload, library, row.operationId)
      await acknowledge(row, atom.id, atom)
    } catch (error) {
      if (error instanceof ApiError && error.code === 41001 && await recover(row, library)) return
      throw error
    }
  } catch (error) {
    if (error instanceof InvalidResponse) {
      await deferDelivery(row)
      return
    }
    if (error instanceof ApiError) {
      if (error.status === 429 || error.status >= 500) {
        if (await deferDelivery(row, error.status, error.retryAt)) return 'throttled'
        return
      }
      if (error.status === 400 || error.code === 40902 || error.status === 422) {
        await transition(row, 'rejected', error.code)
        return
      }
    }
    throw error
  }
}

// Automatic recovery may read receipts but must never issue a destructive request.
async function verifyDeletions(library: Library) {
  for (const row of await listDeletions()) {
    if (!sameLibrary(row.library, library)) continue
    let confirmed: boolean
    try {
      confirmed = await deletionConfirmed(row)
    } catch (error) {
      // A mismatched receipt is specific to this intent. Keep its tombstone but
      // still check the others. Avoid hammering a rate-limited or unhealthy route.
      if (error instanceof InvalidResponse) continue
      if (error instanceof ApiError && (error.status === 429 || error.status >= 500)) break
      throw error
    }
    if (confirmed) await finishDeletion(row)
  }
}

async function sendDeletion(row: PendingDelete) {
  try {
    await deleteWithReceipt(row)
    await finishDeletion(row)
  } catch (error) {
    // Only definitive failures release the intent. A timeout, invalid body, or
    // an operation identity conflict must remain available for inspection.
    if (error instanceof ApiError && [40000, 40400, 40900, 41200, 42800].includes(error.code)) {
      await finishDeletion(row)
    }
    throw error
  }
}

async function deletionUpdated() {
  notifyMirror()
  try { await refresh(browserOffline() ? 'offline' : 'idle') }
  catch { emit({ status: 'error' }) }
}

export async function deleteOnline(id: number, version: number) {
  return withLibrary(async (library, supported) => {
    if ((await listDeletions()).some(row => row.id === id)) throw new Error('删除结果待核对')
    try {
      if (!supported) {
        if ((await getMirror()).requiresDeleteReceipt) throw new VersionCheckUnavailable()
        // Compatibility with a positively identified V5 service. Never downgrade
        // an existing key or an ambiguous V6 response to an unguarded request.
        await invalidateAtom(id, library)
        return await deleteAtomRaw(id, library, version)
      }
      await sendDeletion(await beginDeletion(id, version, library))
      return null
    } finally { await deletionUpdated() }
  }, { requireVersion: true })
}

async function reviewDeletion(row: PendingDelete, retry: boolean) {
  await withLibrary(async (library, supported) => {
    if (!supported) throw new VersionCheckUnavailable()
    const entry = (await listDeletions()).find(item => item.id === row.id && item.version === row.version &&
      item.operationId === row.operationId && sameLibrary(item.library, library) && sameLibrary(item.library, row.library))
    if (!entry) throw new Error('删除记录已变更')
    try {
      if (await deletionConfirmed(entry) || !retry) await finishDeletion(entry)
      else await sendDeletion(entry)
      await updateMirror(await inspectLibrary())
    } finally { await deletionUpdated() }
  }, { requireVersion: true })
}

export const retryDeletion = (row: PendingDelete) => reviewDeletion(row, true)
export const dismissDeletion = (row: PendingDelete) => reviewDeletion(row, false)

type Capabilities = Awaited<ReturnType<typeof readCapabilities>>

async function updateMirror(before: Capabilities, compare = false) {
  const { library, catalogueRevision } = before
  await verifyDeletions(library)
  const base = await getMirror()
  const { atoms, edges } = await fetchMirror(library)
  const after = await inspectLibrary()
  // Page sizes and IDs alone cannot detect a delete and insertion that
  // cancel each other. Compare the full revision as a string, including
  // upgrades/downgrades in the middle of the read. Never mix two epochs.
  const applied = sameLibrary(library, after.library) && catalogueRevision === after.catalogueRevision &&
    await replaceMirror(base, atoms, edges, compare, catalogueRevision)
  if (!applied) throw new Error('同步期间数据已变化，请重新核对')
  return applied !== 'unchanged'
}

type CatalogueResult = 'updated' | 'pending' | 'changed' | 'error' | 'offline'
let catalogueRead: Promise<CatalogueResult> | undefined

// Refresh the complete scoped snapshot, even when the visible list is filtered.
// Reading the catalogue must not retry a POST or override the outbox backoff.
export function refreshCatalogue(): Promise<CatalogueResult> {
  return readCatalogue(false)
}

let explicitRefresh = false

function readCatalogue(background: boolean): Promise<CatalogueResult> {
  if (!background) explicitRefresh = true
  if (catalogueRead) return catalogueRead
  catalogueRead = exclusive<CatalogueResult>(async () => {
    if (browserOffline()) {
      await refresh('offline')
      return 'offline'
    }
    await refresh('syncing')
    const restoring = libraryChanged
    const updated = await updateMirror(await inspectLibrary(), background && !restoring)
    await refresh('idle')
    if (updated || explicitRefresh) notifyMirror()
    if (snapshot.status === 'changed') return 'changed'
    return snapshot.pending ? 'pending' : 'updated'
  }).catch(async (error): Promise<CatalogueResult> => {
    const status = isOfflineError(error) ? 'offline' : 'error'
    try { await refresh(status) }
    catch { emit({ status: 'error' }) }
    return libraryChanged ? 'changed' : status
  }).finally(() => { catalogueRead = undefined; explicitRefresh = false })
  return catalogueRead
}

// Reuse the existing serialized interval. Never turn a read into a forced
// outbox retry, refresh a hidden tab or copy all pages of an unchanged library.
async function probeCatalogue() {
  if (versionedCatalogue === false || catalogueRead ||
      document.visibilityState !== 'visible' || Date.now() < nextProbeAt) return
  try {
    const recovering = versionedCatalogue === undefined || libraryChanged
    const before = await inspectLibrary()
    if (document.visibilityState !== 'visible' || browserOffline()) return
    const mirror = await getMirror()
    if (recovering || before.catalogueRevision !== mirror.catalogueRevision) {
      const updated = await updateMirror(before, !recovering)
      await refresh('idle')
      if (updated) notifyMirror()
    } else if (probeFailures > 0) {
      await refresh('idle')
    }
    probeFailures = 0
    nextProbeAt = 0
  } catch (error) {
    probeFailures = Math.min(probeFailures + 1, 6)
    const delay = Math.min(120000, 5000 * 2 ** (probeFailures - 1))
    nextProbeAt = Math.max(Date.now() + delay, error instanceof ApiError ? error.retryAt ?? 0 : 0)
    throw error
  }
}

async function synchronize(force: boolean, periodic: boolean) {
  if (browserOffline()) return refresh('offline')
  const all = await listMutations()
  const now = Date.now()
  // Unlike an isolated item failure, a 429 or a 503 with Retry-After
  // applies to the whole creation queue, across restarts and manual retries.
  const paused = all.some(row => row.state === 'verify' && row.throttled && row.nextAttemptAt && row.nextAttemptAt > now)
  const rows = paused ? [] : all.filter((row): row is Pending =>
    (row.state === 'ready' || row.state === 'verify') && (force || !row.nextAttemptAt || row.nextAttemptAt <= now))
  if (!force && !rows.length) {
    await refresh(snapshot.status)
    // A pending deletion intentionally hides its target and cannot establish
    // a complete revision. Reconcile on explicit reads, resume or reconnect.
    if (periodic && !paused && !snapshot.deletions.length && !all.some(row => row.state === 'verify')) {
      await probeCatalogue()
    }
    return
  }
  await refresh('syncing')
  const before = await inspectLibrary()
  const { library } = before
  let replaced = false
  try {
    for (const row of rows) {
      if (await deliver(row, library) === 'throttled') {
        await refresh('idle')
        return
      }
    }
    // A delivery can advance the server revision before the first page.
    await updateMirror(rows.length ? await inspectLibrary() : before)
    replaced = true
    await refresh('idle')
  } finally {
    // A receipt or rejection may already be durable even if the full pull failed.
    if (rows.length || replaced) notifyMirror()
  }
}

function schedule(force: boolean, newIntent = false, periodic = false): Promise<void> {
  requestedPull ||= force
  if (running) {
    requestedPass ||= newIntent || force
    return running
  }
  running = (async () => {
    do {
      const full = requestedPull
      requestedPass = requestedPull = false
      try {
        const probe = periodic
        periodic = false
        await exclusive(() => synchronize(full, probe))
      } catch (error) {
        if (error instanceof ApiError && error.retryAt) nextProbeAt = Math.max(nextProbeAt, error.retryAt)
        try { await refresh(isOfflineError(error) ? 'offline' : 'error') }
        catch { emit({ status: 'error' }) }
      }
    } while (requestedPass)
  })().finally(() => { running = undefined })
  return running
}

export const pull = () => schedule(true)
export const flush = () => schedule(false)
export const notifyQueued = () => schedule(false, true)

export function startSync(): void {
  if (started) return
  started = true
  mirrorChannel()?.addEventListener('message', event => {
    if (event.data !== 'refresh') return
    window.dispatchEvent(new Event('aether:mirror-updated'))
    void refresh(snapshot.status).catch(() => emit({ status: 'error' }))
  })
  // A tab can be suspended for hours. Read the current library once on
  // resumption. Never force a creation retry or a DELETE on a visibility event.
  let hidden = document.visibilityState === 'hidden'
  let resumeTimer: number | undefined
  let waitingForCatalogue = false
  const resume = () => {
    window.clearTimeout(resumeTimer)
    resumeTimer = window.setTimeout(() => {
      if (document.visibilityState !== 'visible' || browserOffline()) return
      // Another foreground transition may postdate the in-flight snapshot.
      // Coalesce all such transitions into one follow-up, only while visible.
      if (!catalogueRead) {
        void readCatalogue(true)
      } else if (!waitingForCatalogue) {
        waitingForCatalogue = true
        void catalogueRead.then(() => {
          waitingForCatalogue = false
          if (document.visibilityState === 'visible' && !browserOffline()) resume()
        })
      }
    }, 120)
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      hidden = true
      window.clearTimeout(resumeTimer)
    } else if (hidden && document.visibilityState === 'visible') {
      hidden = false
      resume()
    }
  })
  window.addEventListener('pageshow', event => { if (event.persisted) resume() })
  window.addEventListener('online', () => void pull())
  window.addEventListener('offline', () => {
    if (browserOffline()) emit({ status: libraryChanged ? 'changed' : 'offline' })
  })
  void pull()
  window.setInterval(() => void schedule(false, false, true), 5000)
}
