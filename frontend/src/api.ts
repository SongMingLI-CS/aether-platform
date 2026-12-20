import type { AtomResponse, ConnectionResponse, ConnectionStatus, PageResult } from './types'
import {
  cacheConnection, getAllAtoms, getAllConnections, getMirror, invalidateAtom, listMutations,
  graphSnapshot, queueAtom, safeConnection, sameLibrary, type Draft, type Mirror,
} from './localdb'
import {
  ApiError, VersionCheckUnavailable, capabilities, fetchMirror, readCapabilities, connectAtomsRaw, currentAtom, isOfflineError, listAtomsRaw, listConnectionsRaw, requireServerId, searchAtomsRaw,
  updateConnectionStatusRaw, type AtomQuery, type ConnectionQuery,
} from './transport'
import { deleteOnline, notifyMirror, notifyQueued, readScope, withLibrary } from './sync'

export { pingBackend } from './transport'
export type { AtomQuery, ConnectionQuery } from './transport'

function filterAtoms(cached: AtomResponse[], params: AtomQuery) {
  let list = cached
  if (params.contentType) list = list.filter((a) => a.contentType === params.contentType)
  if (params.keyword) {
    const keyword = params.keyword.trim().toLowerCase()
    list = list.filter((a) => a.contentText.toLowerCase().includes(keyword))
  }
  return list
}

function paginateAtoms(cached: AtomResponse[], params: AtomQuery): PageResult<AtomResponse> {
  const list = filterAtoms(cached, params)
  const start = params.page * params.size
  return {
    totalElements: list.length,
    totalPages: Math.max(1, Math.ceil(list.length / params.size)),
    page: params.page,
    size: params.size,
    content: list.slice(start, start + params.size),
  }
}

function paginateConnections(cached: ConnectionResponse[], params: ConnectionQuery): PageResult<ConnectionResponse> {
  let list = cached
  if (params.status) list = list.filter((c) => c.status === params.status)
  const start = params.page * params.size
  return {
    totalElements: list.length,
    totalPages: Math.max(1, Math.ceil(list.length / params.size)),
    page: params.page,
    size: params.size,
    content: list.slice(start, start + params.size),
  }
}

export async function searchAtoms(query: string, limit = 20, onMode?: (textOnly: boolean) => void) {
  const { library } = await readScope()
  return searchAtomsRaw(query, limit, onMode, library)
}

export async function selectedAtom(id: number) {
  requireServerId(id)
  const { mirror, library } = await readScope()
  try {
    return await currentAtom(id, library ?? await capabilities())
  } catch (error) {
    // A scoped miss is also evidence for the next offline read. Only notify when
    // a cached entry was removed, or the detail view could reload indefinitely.
    if (error instanceof ApiError && error.status === 404 && error.code === 40400 && mirror?.library) {
      if (await invalidateAtom(id, mirror.library)) notifyMirror()
    }
    // A definite 404/409 must never resurrect an old cached row.
    if (!isOfflineError(error) || !mirror?.library) throw error
    const cached = (await getAllAtoms()).find(atom => atom.id === id)
    if (!cached) throw error
    return cached
  }
}

// Pending drafts occupy the first slots. At most two server pages are needed for the rest.
async function pageWithDrafts(params: AtomQuery, mirror: Mirror, drafts: AtomResponse[]): Promise<PageResult<AtomResponse>> {
  const { page, size } = params
  const start = page * size
  const local = filterAtoms(drafts, params)
  const offset = Math.max(0, start - local.length)
  const remotePage = Math.floor(offset / size)
  const first = await listAtomsRaw({ ...params, page: remotePage }, mirror.library)
  const content = local.slice(start, start + size)
  content.push(...first.content.slice(offset % size, offset % size + size - content.length))
  const totalElements = local.length + first.totalElements
  if (content.length < size && start + content.length < totalElements) {
    const second = await listAtomsRaw({ ...params, page: remotePage + 1 }, mirror.library)
    if (second.totalElements !== first.totalElements) throw new Error('列表已变化，请刷新')
    content.push(...second.content.slice(0, size - content.length))
  }
  return { page, size, content, totalElements, totalPages: Math.ceil(totalElements / size) }
}

export async function listAtoms(params: AtomQuery): Promise<PageResult<AtomResponse>> {
  const { mirror, library } = await readScope()
  if (!mirror) return listAtomsRaw(params, library)
  const rows = await listMutations()
  try {
    if (rows.some(row => row.state === 'ready' || row.state === 'verify')) {
      const cached = await getAllAtoms()
      // A lost response may already be present on the server. Do not merge an uncertain
      // intent with its own server copy. A verified mirror remains an atomic baseline.
      if (mirror.lastSyncAt || rows.some(row => row.state === 'verify')) return paginateAtoms(cached, params)
      return await pageWithDrafts(params, mirror, cached.filter(atom => atom.id < 0))
    }
    return await listAtomsRaw(params, mirror.library)
  } catch (e) {
    if (!isOfflineError(e)) throw e
    const cached = await getAllAtoms()
    if (cached.length === 0 && !(await getMirror()).lastSyncAt) throw e
    return paginateAtoms(cached, params)
  }
}

export async function createAtom(payload: Draft): Promise<AtomResponse> {
  const saved = await queueAtom(payload)
  notifyMirror(false)
  void notifyQueued()
  return saved
}

// Deletion is online-only. Automatic recovery is limited to receipt lookups.
export async function deleteAtom(id: number, version: number): Promise<null> {
  requireServerId(id)
  if (!Number.isSafeInteger(version) || version < 0 || version >= Number.MAX_SAFE_INTEGER) throw new VersionCheckUnavailable()
  return deleteOnline(id, version)
}

async function connections(params: ConnectionQuery, atomId?: number): Promise<PageResult<ConnectionResponse>> {
  try {
    const { library } = await readScope()
    const page = await listConnectionsRaw(params, atomId, library)
    return { ...page, content: page.content.map(safeConnection) }
  } catch (e) {
    if (!isOfflineError(e) || !(await getMirror()).lastSyncAt) throw e
    const cached = await getAllConnections()
    const rows = atomId ? cached.filter(c => c.sourceAtomId === atomId || c.targetAtomId === atomId) : cached
    return paginateConnections(rows, params)
  }
}

export function listConnections(params: ConnectionQuery) {
  return connections(params)
}

// A graph belongs to one scope and one revision. Never fall back separately
// for a page or an edge stream after part of the graph has already arrived.
export async function loadGraph(isCurrent: () => boolean) {
  const checkView = () => {
    if (!isCurrent()) throw new DOMException('View changed', 'AbortError')
  }
  checkView()
  const { mirror, library, initial } = await readScope()
  checkView()
  try {
    const before = initial ?? await readCapabilities()
    checkView()
    if (library && !sameLibrary(library, before.library)) throw new Error('知识库已变更，请核对同步详情')
    const cached = mirror && await graphSnapshot(before.library, before.catalogueRevision)
    checkView()
    if (cached?.graph) return cached.graph

    const { atoms, edges } = await fetchMirror(before.library, isCurrent)
    checkView()
    if (before.catalogueRevision !== undefined) {
      const after = await readCapabilities()
      checkView()
      if (!sameLibrary(before.library, after.library) || before.catalogueRevision !== after.catalogueRevision) {
        throw new Error('图谱加载期间数据已变化，请刷新')
      }
    }
    const ids = new Set(atoms.map(atom => atom.id))
    if (edges.some(edge => !ids.has(edge.sourceAtomId) || !ids.has(edge.targetAtomId))) {
      throw new Error('图谱连接缺少端点，请刷新')
    }
    // Another window may have committed a mirror or hidden an endpoint mid-read.
    const latest = mirror && await graphSnapshot(before.library, before.catalogueRevision, 'finish')
    checkView()
    return latest?.graph ?? { atoms: [...(latest?.drafts ?? []), ...atoms], connections: edges.map(safeConnection) }
  } catch (error) {
    checkView()
    if (!isOfflineError(error) || !mirror?.library) throw error
    const cached = await graphSnapshot(mirror.library, undefined, 'offline')
    checkView()
    if (!cached.graph) throw error
    return cached.graph
  }
}

export async function listAtomConnections(id: number, params: { page: number; size: number }) {
  requireServerId(id)
  return connections(params, id)
}

function checkedEdge(edge: ConnectionResponse, status: ConnectionStatus) {
  requireServerId(edge.id)
  requireServerId(edge.sourceAtomId)
  requireServerId(edge.targetAtomId)
  if (edge.sourceAtomId === edge.targetAtomId || edge.status !== status ||
      typeof edge.sourceText !== 'string' || typeof edge.targetText !== 'string' ||
      !Number.isFinite(edge.similarity) || edge.similarity < 0 || edge.similarity > 1 ||
      !Number.isFinite(Date.parse(edge.createdAt))) {
    throw new Error('Invalid connection response')
  }
  return safeConnection(edge)
}

export async function updateConnectionStatus(id: number, status: ConnectionStatus) {
  requireServerId(id)
  return withLibrary(async library => {
    const edge = checkedEdge(await updateConnectionStatusRaw(id, status, library), status)
    if (edge.id !== id) throw new Error('Unexpected connection id')
    await cacheConnection(edge, library)
    notifyMirror()
    return edge
  }, { requireVersion: true })
}

export async function connectAtoms(sourceAtomId: number, targetAtomId: number) {
  requireServerId(sourceAtomId)
  requireServerId(targetAtomId)
  if (sourceAtomId === targetAtomId) throw new Error('Choose two different atoms')
  return withLibrary(async library => {
    const edge = checkedEdge(await connectAtomsRaw(sourceAtomId, targetAtomId, library), 'CONFIRMED')
    const matches = (edge.sourceAtomId === sourceAtomId && edge.targetAtomId === targetAtomId) ||
      (edge.sourceAtomId === targetAtomId && edge.targetAtomId === sourceAtomId)
    if (!matches || edge.origin !== 'MANUAL') throw new Error('Unexpected connection pair or origin')
    await cacheConnection(edge, library)
    notifyMirror()
    return edge
  }, { requireVersion: true })
}
