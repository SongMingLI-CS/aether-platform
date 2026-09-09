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

const API_BASE = (typeof window !== 'undefined' && window.aether?.backendUrl) || ''
const V1 = `${API_BASE}/api/v1`

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json' },
    ...init,
  })
  const body = (await res.json()) as Result<T>
  if (!res.ok || body.code !== 0) {
    throw new Error(body.message || `HTTP ${res.status}`)
  }
  return body.data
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
  if (!res.ok) throw new Error(`导出失败 HTTP ${res.status}`)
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
  const parsed = JSON.parse(text) as { atoms?: AtomImportItem[] }
  if (!parsed.atoms || parsed.atoms.length === 0) {
    throw new Error('文件中没有可导入的知识原子')
  }
  const res = await fetch(`${V1}/atoms/import`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ atoms: parsed.atoms }),
  })
  const body = (await res.json()) as Result<AtomImportSummary>
  if (!res.ok || body.code !== 0) throw new Error(body.message || `HTTP ${res.status}`)
  return body.data
}
