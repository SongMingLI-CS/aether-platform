import type {
  AtomImportItem,
  AtomImportSummary,
  AtomResponse,
  ConnectionResponse,
  ConnectionStatus,
  ContentType,
  PageResult,
  Result,
  TagCount,
} from './types'

export const API_BASE = (typeof window !== 'undefined' && window.aether?.backendUrl) || ''
const V1 = `${API_BASE}/api/v1`

/** Requests are aborted after this long so a hung backend surfaces as an error. */
const REQUEST_TIMEOUT_MS = 15000

export interface PingInfo {
  status: string
  version?: string
  outbox?: { pending: number }
}

function isAbortError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { name?: string }).name === 'AbortError'
  )
}

/**
 * Reads the unified `Result` envelope. Tolerates empty bodies (204/HEAD) and
 * converts non-JSON payloads (proxy/HTML error pages) into a readable error
 * instead of leaking a raw `SyntaxError`.
 */
async function readEnvelope<T>(res: Response): Promise<Result<T>> {
  const text = await res.text()
  if (!text) {
    if (res.ok) {
      return { code: 0, message: 'OK', data: null as T, timestamp: '' }
    }
    throw new Error(`HTTP ${res.status}`)
  }
  try {
    return JSON.parse(text) as Result<T>
  } catch {
    throw new Error(`服务端返回了非 JSON 响应（HTTP ${res.status}）`)
  }
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
  let res: Response
  try {
    res = await fetch(url, {
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      signal: controller.signal,
      ...init,
    })
  } catch (error) {
    throw new Error(
      isAbortError(error)
        ? '请求超时：后端未在预期时间内响应'
        : `无法连接后端：${(error as Error).message}`,
    )
  } finally {
    clearTimeout(timer)
  }
  const body = await readEnvelope<T>(res)
  if (!res.ok || body.code !== 0) {
    throw new Error(body.message || `HTTP ${res.status}`)
  }
  return body.data
}

/** Liveness probe; uses the desktop bridge base URL when running in Electron. */
export function getPing(): Promise<PingInfo> {
  return request<PingInfo>(`${API_BASE}/api/ping`)
}

export interface AtomQuery {
  page: number
  size: number
  keyword?: string
  contentType?: ContentType | ''
  tag?: string
}

export interface ConnectionQuery {
  page: number
  size: number
  status?: ConnectionStatus | ''
}

export type AtomCreatePayload = {
  title?: string
  contentText: string
  contentType: ContentType
  tags?: string[]
}

export type AtomUpdatePayload = Partial<AtomCreatePayload>

export function listAtoms(params: AtomQuery): Promise<PageResult<AtomResponse>> {
  const qs = new URLSearchParams({ page: String(params.page), size: String(params.size) })
  if (params.keyword) qs.set('keyword', params.keyword)
  if (params.contentType) qs.set('contentType', params.contentType)
  if (params.tag) qs.set('tag', params.tag)
  return request<PageResult<AtomResponse>>(`${V1}/atoms?${qs.toString()}`)
}

export function createAtom(payload: AtomCreatePayload): Promise<AtomResponse> {
  return request<AtomResponse>(`${V1}/atoms`, { method: 'POST', body: JSON.stringify(payload) })
}

export function updateAtom(id: number, payload: AtomUpdatePayload): Promise<AtomResponse> {
  return request<AtomResponse>(`${V1}/atoms/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(payload),
  })
}

export function deleteAtom(id: number): Promise<null> {
  return request<null>(`${V1}/atoms/${id}`, { method: 'DELETE' })
}

export function listConnections(params: ConnectionQuery): Promise<PageResult<ConnectionResponse>> {
  const qs = new URLSearchParams({ page: String(params.page), size: String(params.size) })
  if (params.status) qs.set('status', params.status)
  return request<PageResult<ConnectionResponse>>(`${V1}/connections?${qs.toString()}`)
}

export function listAtomConnections(
  id: number,
  params: { page: number; size: number },
): Promise<PageResult<ConnectionResponse>> {
  const qs = new URLSearchParams({ page: String(params.page), size: String(params.size) })
  return request<PageResult<ConnectionResponse>>(`${V1}/atoms/${id}/connections?${qs.toString()}`)
}

export function updateConnectionStatus(
  id: number,
  status: ConnectionStatus,
): Promise<ConnectionResponse> {
  return request<ConnectionResponse>(`${V1}/connections/${id}`, {
    method: 'PATCH',
    body: JSON.stringify({ status }),
  })
}

export function listTags(page = 0, size = 100): Promise<PageResult<TagCount>> {
  return request<PageResult<TagCount>>(`${V1}/tags?page=${page}&size=${size}`)
}

export async function exportAtomsFile(): Promise<void> {
  const res = await fetch(`${V1}/atoms/export`, { headers: { Accept: 'application/json' } })
  if (!res.ok) {
    // Surface the backend's unified error message instead of a bare status code.
    const body = await readEnvelope<unknown>(res).catch(() => null)
    throw new Error(body?.message || `导出失败 HTTP ${res.status}`)
  }
  const blob = await res.blob()
  const disposition = res.headers.get('Content-Disposition') ?? ''
  const name = /filename="?([^";]+)"?/.exec(disposition)?.[1] ?? 'aether-atoms.json'
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.click()
  URL.revokeObjectURL(url)
}

export async function importAtomsFile(file: File): Promise<AtomImportSummary> {
  const text = await file.text()
  let parsed: { atoms?: AtomImportItem[] }
  try {
    parsed = JSON.parse(text) as { atoms?: AtomImportItem[] }
  } catch {
    throw new Error('文件不是合法的 JSON 导出文件')
  }
  if (!parsed.atoms || parsed.atoms.length === 0) {
    throw new Error('文件中没有可导入的知识原子')
  }
  const res = await fetch(`${V1}/atoms/import`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ atoms: parsed.atoms }),
  })
  const body = await readEnvelope<AtomImportSummary>(res)
  if (!res.ok || body.code !== 0) throw new Error(body.message || `HTTP ${res.status}`)
  return body.data
}
