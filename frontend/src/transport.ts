import type { AtomResponse, ConnectionResponse, ConnectionStatus, PageResult, Result, SearchHitResponse } from './types'
import type { Draft, Library, Pending, PendingDelete } from './localdb'

export type BackendCommand =
  | { action: 'ping' | 'capabilities' }
  | { action: 'receipt'; scope: Library; operationId: string }
  | { action: 'atom'; scope: Library; id: number }
  | { action: 'deleteWithReceipt'; scope: Library; id: number; version: number; operationId: string }
  | { action: 'deleteAtom'; scope: Library; id: number; version: number }
  | { action: 'createAtom'; scope: Library; operationId: string; draft: Draft }
  | { action: 'status'; scope: Library; id: number; status: ConnectionStatus }
  | { action: 'connect'; scope: Library; sourceAtomId: number; targetAtomId: number }
  | { action: 'atoms'; scope?: Library | null; params: AtomQuery }
  | { action: 'connections'; scope?: Library | null; params: ConnectionQuery; atomId?: number }
  | { action: 'search'; scope?: Library | null; query: string; limit: number }

// The request may have committed even if its response cannot be verified.
export class InvalidResponse extends Error {}

// Keep the retry policy shared between browser fetch and the desktop bridge.
// Reject ambiguous dates (Date.parse also accepts numeric-looking strings).
function retryDeadline(value?: string | null): number | undefined {
  if (!value || typeof value !== 'string' || value.length > 64) return
  const now = Date.now()
  const limit = now + 86400000
  const hint = value.trim()
  if (/^\d+$/.test(hint)) return Math.min(now + Number(hint) * 1000, limit)
  const date = Date.parse(hint)
  if (!Number.isFinite(date) || new Date(date).toUTCString() !== hint || date <= now) return
  return Math.min(date, limit)
}

export class ApiError extends Error {
  readonly status: number
  readonly code: number
  readonly retryAt?: number
  constructor(status: number, code: number, message: string, retryAfter?: string | null) {
    super(message)
    this.status = status
    this.code = code
    if (status === 429 || status === 503) this.retryAt = retryDeadline(retryAfter)
  }
}

// Electron speaks to a loopback service through the main process. Losing
// internet connectivity alone says nothing about that service's availability.
export function browserOffline() {
  return !window.aether?.invokeBackend && navigator.onLine === false
}

async function request<T>(command: BackendCommand, path: string, init: RequestInit = {},
    onMode?: (textOnly: boolean) => void): Promise<T> {
  const unwrap = (status: number, body: Result<T>, mode?: string | null, retryAfter?: string) => {
    if (!Number.isInteger(body?.code)) throw new InvalidResponse('Invalid API response')
    if (status < 200 || status >= 300 || body.code !== 0) {
      throw new ApiError(status, body.code, body.message || 'HTTP ' + status, retryAfter)
    }
    onMode?.(mode === 'text')
    return body.data
  }
  if (window.aether?.invokeBackend) {
    const res = await window.aether.invokeBackend(command).catch(() => {
      throw new InvalidResponse('Desktop request could not be confirmed')
    })
    if ('offline' in res) throw new TypeError('Local backend unavailable')
    return unwrap(res.status, res.body as Result<T>, res.searchMode, res.retryAfter)
  }
  if (browserOffline()) throw new TypeError('Browser is offline')
  const headers = new Headers(init.headers)
  if (init.body) headers.set('Content-Type', 'application/json')
  const controller = new AbortController()
  const timer = window.setTimeout(() => controller.abort(), 15000)
  try {
    const res = await fetch(command.action === 'ping' ? '/api/ping' : '/api/v1' + path, {
      ...init, headers, cache: 'no-store', signal: controller.signal, redirect: 'error',
    })
    // A proxy can return plain text instead of the application's JSON envelope.
    if (res.status === 429 || res.status >= 500) {
      throw new ApiError(res.status, res.status, 'HTTP ' + res.status, res.headers.get('Retry-After'))
    }
    const body = await res.json().catch(error => {
      if (isOfflineError(error)) throw error
      throw new InvalidResponse('Invalid API response')
    })
    return unwrap(res.status, body as Result<T>, res.headers.get('X-Search-Mode'))
  } finally {
    window.clearTimeout(timer)
  }
}

export function pingBackend() {
  return request<{ status: string }>({ action: 'ping' }, '/ping')
}

export function isOfflineError(error: unknown): boolean {
  if (error instanceof ApiError) return false
  return error instanceof TypeError ||
    (error instanceof DOMException && error.name === 'AbortError')
}

export function requireServerId(id: number) {
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error('请等待笔记同步完成')
}

function libraryHeaders(library: Library) {
  return { 'X-Library-Id': library.libraryId, 'X-Library-Epoch': library.epoch }
}

export class VersionCheckUnavailable extends Error {}

export async function readCapabilities(requireVersion = false) {
  const caps = await request<Library & { protocolVersion: number; features: string[]; catalogueRevision?: string }>({ action: 'capabilities' }, '/capabilities')
  if (caps?.protocolVersion !== 1 || !Array.isArray(caps.features) || !caps.features.includes('atom-create-v1') ||
      !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(caps.libraryId) ||
      !/^[1-9]\d{0,18}$/.test(caps.epoch)) {
    throw new Error('当前后端不支持创建回执，已暂停同步')
  }
  if (requireVersion && !caps.features.includes('atom-version-v1')) throw new VersionCheckUnavailable()
  const catalogueRevision = caps.features.includes('catalogue-revision-v1') ? caps.catalogueRevision : undefined
  if (caps.features.includes('catalogue-revision-v1') && (typeof catalogueRevision !== 'string' ||
      !/^(0|[1-9]\d{0,18})$/.test(catalogueRevision) ||
      (catalogueRevision.length === 19 && catalogueRevision > '9223372036854775807'))) {
    throw new InvalidResponse('Invalid catalogue revision')
  }
  return {
    catalogueRevision,
    library: { libraryId: caps.libraryId, epoch: String(caps.epoch) },
    supportsDeleteReceipt: caps.features.includes('atom-delete-v1'),
  }
}

export async function capabilities(): Promise<Library> {
  return (await readCapabilities()).library
}

type Receipt = Library & {
  operationId: string
  resourceId: number
  visible: boolean
  appliedVersion: number
  appliedAt: string
  kind?: 'CREATE' | 'DELETE'
}

function validateReceipt(result: Receipt, operationId: string, library: Library) {
  if (result?.operationId !== operationId || result.libraryId !== library.libraryId || result.epoch !== library.epoch ||
      !Number.isSafeInteger(result.resourceId) || result.resourceId <= 0 || typeof result.visible !== 'boolean' ||
      !Number.isSafeInteger(result.appliedVersion) || result.appliedVersion < 0 ||
      typeof result.appliedAt !== 'string' || !Number.isFinite(Date.parse(result.appliedAt))) {
    throw new InvalidResponse('Invalid operation receipt')
  }
  return result
}

async function lookup(operationId: string, library: Library) {
  try {
    const result = await request<Receipt>({ action: 'receipt', scope: library, operationId },
      '/operations/' + operationId, { headers: libraryHeaders(library) })
    return validateReceipt(result, operationId, library)
  } catch (error) {
    if (error instanceof ApiError && error.status === 404 && error.code === 40400) return null
    throw error
  }
}

export async function receipt(row: Pending, library: Library) {
  const result = await lookup(row.operationId, library)
  // A V5 creation receipt had no kind. Never consume a deletion as a creation.
  if (result && result.kind !== undefined && result.kind !== 'CREATE') throw new InvalidResponse('Wrong receipt kind')
  return result
}

function validateDelete(result: Receipt, row: PendingDelete) {
  validateReceipt(result, row.operationId, row.library)
  if (result.kind !== 'DELETE' || result.resourceId !== row.id || result.visible ||
      result.appliedVersion !== row.version + 1) throw new InvalidResponse('Deletion not confirmed')
}

export async function deletionConfirmed(row: PendingDelete) {
  const result = await lookup(row.operationId, row.library)
  if (!result) return false
  validateDelete(result, row)
  return true
}

export async function deleteWithReceipt(row: PendingDelete) {
  const { id, library, version, operationId } = row
  const data = await request<Receipt>({ action: 'deleteWithReceipt', scope: library, id, version, operationId },
    '/atoms/' + id, { method: 'DELETE', headers: { ...libraryHeaders(library),
      'X-Expected-Version': String(version), 'Idempotency-Key': operationId } })
  validateDelete(data, row)
}

function validateAtom(atom: AtomResponse) {
  if (!Number.isSafeInteger(atom?.id) || atom.id <= 0 ||
      typeof atom.contentText !== 'string' || !['TEXT', 'MARKDOWN', 'IMAGE_URL'].includes(atom.contentType) ||
      !Number.isSafeInteger(atom.version) || atom.version < 0 || !Number.isFinite(Date.parse(atom.updatedAt))) {
    throw new InvalidResponse('Invalid atom response')
  }
  return atom
}

export async function currentAtom(id: number, library: Library) {
  const atom = validateAtom(await request<AtomResponse>({ action: 'atom', scope: library, id }, '/atoms/' + id, { headers: libraryHeaders(library) }))
  if (atom.id !== id) throw new InvalidResponse('Invalid resource identity')
  return atom
}

export async function createAtomRaw(payload: Draft, library: Library, operationId: string) {
  const draft = { contentText: payload.contentText, contentType: payload.contentType }
  const data = await request<AtomResponse>({ action: 'createAtom', scope: library, operationId, draft }, '/atoms', {
    method: 'POST', headers: { ...libraryHeaders(library), 'Idempotency-Key': operationId },
    body: JSON.stringify(draft),
  })
  validateAtom(data)
  if (data.contentText !== draft.contentText || data.contentType !== draft.contentType)
    throw new InvalidResponse('创建响应与原稿不符，须核对操作回执')
  return data
}

export function deleteAtomRaw(id: number, library: Library, version: number) {
  return request<null>({ action: 'deleteAtom', scope: library, id, version }, '/atoms/' + id, {
    method: 'DELETE', headers: { ...libraryHeaders(library), 'X-Expected-Version': String(version) },
  })
}

export function updateConnectionStatusRaw(id: number, status: ConnectionStatus, library: Library) {
  return request<ConnectionResponse>({ action: 'status', scope: library, id, status }, '/connections/' + id, {
    method: 'PATCH', headers: libraryHeaders(library), body: JSON.stringify({ status }),
  })
}

export function connectAtomsRaw(sourceAtomId: number, targetAtomId: number, library: Library) {
  return request<ConnectionResponse>({ action: 'connect', scope: library, sourceAtomId, targetAtomId }, '/connections', {
    method: 'POST', headers: libraryHeaders(library), body: JSON.stringify({ sourceAtomId, targetAtomId }),
  })
}

export interface AtomQuery {
  page: number
  size: number
  keyword?: string
  contentType?: Draft['contentType'] | ''
}

export interface ConnectionQuery {
  page: number
  size: number
  status?: ConnectionStatus | ''
}

function atomQs(params: AtomQuery): string {
  const qs = new URLSearchParams({ page: String(params.page), size: String(params.size) })
  if (params.keyword) qs.set('keyword', params.keyword)
  if (params.contentType) qs.set('contentType', params.contentType)
  return qs.toString()
}

function connectionQs(params: ConnectionQuery): string {
  const qs = new URLSearchParams({ page: String(params.page), size: String(params.size) })
  if (params.status) qs.set('status', params.status)
  return qs.toString()
}

export function listAtomsRaw(params: AtomQuery, library?: Library | null) {
  return request<PageResult<AtomResponse>>({ action: 'atoms', scope: library, params }, '/atoms?' + atomQs(params), {
    headers: library ? libraryHeaders(library) : undefined,
  })
}

export function listConnectionsRaw(params: ConnectionQuery, atomId?: number, library?: Library | null) {
  const prefix = atomId ? '/atoms/' + atomId : ''
  return request<PageResult<ConnectionResponse>>({ action: 'connections', scope: library, params, atomId }, prefix + '/connections?' + connectionQs(params), {
    headers: library ? libraryHeaders(library) : undefined,
  })
}

export function searchAtomsRaw(query: string, limit: number, onMode?: (textOnly: boolean) => void, library?: Library | null) {
  const qs = new URLSearchParams({ query, limit: String(limit) })
  return request<SearchHitResponse[]>({ action: 'search', query, limit, scope: library }, '/atoms/search?' + qs.toString(), {
    headers: library ? libraryHeaders(library) : undefined,
  }, onMode)
}

// Bound in-flight pages and reject inconsistent offset reads instead of publishing a torn mirror.
export async function allPages<T extends { id: number }>(
  fetchPage: (params: { page: number; size: number }) => Promise<PageResult<T>>,
  isCurrent = () => true,
  allowDrafts = false,
) {
  const result: T[] = []
  const seen = new Set<number>()
  let total: number | undefined
  for (let page = 0; ; page++) {
    if (!isCurrent()) throw new DOMException('View changed', 'AbortError')
    const part = await fetchPage({ page, size: 100 })
    if (!isCurrent()) throw new DOMException('View changed', 'AbortError')
    total ??= part.totalElements
    if (!Number.isSafeInteger(total) || total < 0 || part.totalElements !== total ||
        part.page !== page || !Array.isArray(part.content) || part.content.length !== Math.min(total - result.length, 100)) {
      throw new Error('Inconsistent page')
    }
    for (const item of part.content) {
      if (!allowDrafts || !Number.isSafeInteger(item.id) || item.id >= 0) requireServerId(item.id)
      if (seen.has(item.id)) throw new Error('Duplicate record in snapshot')
      seen.add(item.id)
      result.push(item)
    }
    if (result.length === total) return result
  }
}

export async function fetchMirror(library: Library, isCurrent = () => true) {
  let active = true
  const keepReading = () => active && isCurrent()
  const [atoms, edges] = await Promise.all([
    allPages(params => listAtomsRaw(params, library), keepReading),
    allPages(params => listConnectionsRaw(params, undefined, library), keepReading),
  ]).finally(() => { active = false })
  for (const atom of atoms) validateAtom(atom)
  for (const edge of edges) {
    requireServerId(edge.sourceAtomId)
    requireServerId(edge.targetAtomId)
    if (typeof edge.sourceText !== 'string' || typeof edge.targetText !== 'string' ||
        !['CONFIRMED', 'PENDING', 'IGNORED'].includes(edge.status)) throw new Error('Invalid connection')
  }
  return { atoms, edges }
}
