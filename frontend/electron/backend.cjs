// A renderer can request a named Aether action. Only this module constructs the HTTP request.
function requireValid(condition) {
  if (!condition) throw new Error('Invalid Aether API request')
}

function localOrigin(value) {
  const url = new URL(value)
  requireValid(['http:', 'https:'].includes(url.protocol) &&
    ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) &&
    !url.username && !url.password && url.pathname === '/' && !url.search && !url.hash)
  return url.origin
}

function trustedSender(event, contents, expectedUrl) {
  if (!contents || !event.senderFrame || event.sender !== contents || event.senderFrame !== contents.mainFrame) return false
  return event.senderFrame.url === expectedUrl
}

const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value)
const positive = value => Number.isSafeInteger(value) && value > 0
const contentTypes = ['TEXT', 'MARKDOWN', 'IMAGE_URL']
const statuses = ['PENDING', 'IGNORED', 'CONFIRMED']

function pagination(params, atoms) {
  requireValid(Number.isSafeInteger(params?.page) && params.page >= 0 && params.page <= 2147483647 &&
    positive(params.size) && params.size <= 100)
  const query = new URLSearchParams({ page: String(params.page), size: String(params.size) })
  if (atoms && params.contentType) {
    requireValid(contentTypes.includes(params.contentType))
    query.set('contentType', params.contentType)
  }
  if (atoms && params.keyword) {
    requireValid(typeof params.keyword === 'string' && params.keyword.length <= 10000)
    query.set('keyword', params.keyword)
  }
  if (!atoms && params.status) {
    requireValid(statuses.includes(params.status))
    query.set('status', params.status)
  }
  return query.toString()
}

function buildRequest(command) {
  const { action, scope, operationId, id, draft } = command
  const headers = {}
  if (scope != null) {
    requireValid(uuid(scope.libraryId) && typeof scope.epoch === 'string' && /^[1-9]\d{0,18}$/.test(scope.epoch))
    headers['X-Library-Id'] = scope.libraryId
    headers['X-Library-Epoch'] = scope.epoch
  }
  const read = path => ({ path, headers, method: 'GET' })
  const write = (path, method, body) => {
    requireValid(scope != null)
    if (body) headers['Content-Type'] = 'application/json'
    return { path, method, headers, body: body ? JSON.stringify(body) : undefined }
  }
  switch (action) {
    case 'ping': return read('/api/ping')
    case 'capabilities': return read('/api/v1/capabilities')
    case 'receipt':
      requireValid(scope && uuid(operationId))
      return read('/api/v1/operations/' + operationId)
    case 'atom':
      requireValid(scope && positive(id))
      return read('/api/v1/atoms/' + id)
    case 'atoms': return read('/api/v1/atoms?' + pagination(command.params, true))
    case 'connections': {
      const { atomId, params } = command
      requireValid(atomId == null || positive(atomId))
      return read('/api/v1' + (atomId ? '/atoms/' + atomId : '') + '/connections?' + pagination(params, false))
    }
    case 'search': {
      const { query, limit } = command
      requireValid(typeof query === 'string' && query.length <= 10000 && positive(limit) && limit <= 50)
      return read('/api/v1/atoms/search?' + new URLSearchParams({ query, limit: String(limit) }))
    }
    case 'createAtom':
      requireValid(uuid(operationId) && contentTypes.includes(draft?.contentType) &&
        typeof draft.contentText === 'string' && draft.contentText.trim() && draft.contentText.length <= 10000)
      headers['Idempotency-Key'] = operationId
      return write('/api/v1/atoms', 'POST', { contentText: draft.contentText, contentType: draft.contentType })
    case 'deleteWithReceipt':
    case 'deleteAtom':
      if (action === 'deleteWithReceipt') {
        requireValid(uuid(operationId))
        headers['Idempotency-Key'] = operationId
      } else requireValid(operationId === undefined)
      requireValid(positive(id) && Number.isSafeInteger(command.version) && command.version >= 0)
      headers['X-Expected-Version'] = String(command.version)
      return write('/api/v1/atoms/' + id, 'DELETE')
    case 'connect': {
      const { sourceAtomId, targetAtomId } = command
      requireValid(positive(sourceAtomId) && positive(targetAtomId) && sourceAtomId !== targetAtomId)
      return write('/api/v1/connections', 'POST', { sourceAtomId, targetAtomId })
    }
    case 'status':
      requireValid(positive(id) && ['IGNORED', 'CONFIRMED'].includes(command.status))
      return write('/api/v1/connections/' + id, 'PATCH', { status: command.status })
    default: throw new Error('Unknown Aether action')
  }
}

function createBackend(origin, send = fetch) {
  const base = localOrigin(origin)
  return async command => {
    const { path, ...options } = buildRequest(command)
    const signal = AbortSignal.timeout(15000)
    try {
      const response = await send(base + path, { ...options, signal, redirect: 'error', cache: 'no-store' })
      if (response.status === 429 || response.status >= 500) {
        const retry = response.status === 429 || response.status === 503 ? response.headers.get('Retry-After') : null
        return { status: response.status, body: { code: response.status, message: 'HTTP ' + response.status },
          retryAfter: retry && retry.length <= 64 ? retry : undefined }
      }
      const body = await response.json()
      if (!Number.isInteger(body?.code)) throw new Error('Invalid API response')
      const mode = response.headers.get('X-Search-Mode')
      return { status: response.status, body, searchMode: mode === 'text' || mode === 'hybrid' ? mode : undefined }
    } catch (error) {
      if (signal.aborted || error instanceof TypeError) return { offline: true }
      throw new Error('Invalid Aether API response')
    }
  }
}

module.exports = { localOrigin, trustedSender, createBackend }
