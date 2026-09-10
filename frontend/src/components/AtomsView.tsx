import { useCallback, useEffect, useRef, useState } from 'react'
import {
  createAtom,
  deleteAtom,
  exportAtomsFile,
  importAtomsFile,
  listAtomConnections,
  listAtoms,
  listTags,
  updateAtom,
} from '../api'
import type { AtomImportSummary, AtomResponse, ConnectionResponse, ContentType, TagCount } from '../types'

const PAGE_SIZE = 20

function splitTags(value: string): string[] {
  return value
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean)
}

interface AtomsViewProps {
  focusAtomId?: number | null
  onFocusHandled?: () => void
}

export default function AtomsView({ focusAtomId = null, onFocusHandled }: AtomsViewProps) {
  const [keyword, setKeyword] = useState('')
  // Typed value is debounced before it hits the network (see effect below).
  const [keywordInput, setKeywordInput] = useState('')
  const [tagFilter, setTagFilter] = useState('')
  const [contentType, setContentType] = useState<ContentType | ''>('')
  const [page, setPage] = useState(0)
  const [atoms, setAtoms] = useState<AtomResponse[]>([])
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const [newText, setNewText] = useState('')
  const [newTitle, setNewTitle] = useState('')
  const [newTags, setNewTags] = useState('')
  const [newType, setNewType] = useState<ContentType>('TEXT')

  const [tags, setTags] = useState<TagCount[]>([])
  const [expandedId, setExpandedId] = useState<number | null>(null)
  const [connections, setConnections] = useState<ConnectionResponse[]>([])
  const [connLoading, setConnLoading] = useState(false)
  const [reloadKey, setReloadKey] = useState(0)

  const [editAtom, setEditAtom] = useState<AtomResponse | null>(null)
  const [editText, setEditText] = useState('')
  const [editTitle, setEditTitle] = useState('')
  const [editTags, setEditTags] = useState('')
  const [importMsg, setImportMsg] = useState<string | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)

  const load = useCallback(() => {
    setLoading(true)
    setError(null)
    listAtoms({ page, size: PAGE_SIZE, keyword, contentType, tag: tagFilter })
      .then((data) => {
        setAtoms(data.content)
        setTotal(data.totalElements)
      })
      .catch((e: Error) => setError(e.message))
      .finally(() => setLoading(false))
  }, [page, keyword, contentType, tagFilter, reloadKey])

  useEffect(() => {
    load()
  }, [load])

  // Debounce keyword typing so a search request goes out once the user pauses,
  // instead of one request per keystroke.
  useEffect(() => {
    const timer = setTimeout(() => setKeyword(keywordInput.trim()), 300)
    return () => clearTimeout(timer)
  }, [keywordInput])

  useEffect(() => {
    listTags()
      .then((data) => setTags(data.content))
      .catch(() => setTags([]))
  }, [])

  // External deep link / notification click: expand the requested atom.
  useEffect(() => {
    if (focusAtomId != null) {
      setPage(0)
      setExpandedId(focusAtomId)
      onFocusHandled?.()
    }
  }, [focusAtomId, onFocusHandled])

  useEffect(() => {
    if (expandedId == null) {
      setConnections([])
      return
    }
    setConnLoading(true)
    listAtomConnections(expandedId, { page: 0, size: 10 })
      .then((data) => setConnections(data.content))
      .catch(() => setConnections([]))
      .finally(() => setConnLoading(false))
  }, [expandedId, reloadKey])

  function handleCreate(e: React.FormEvent) {
    e.preventDefault()
    if (!newText.trim()) return
    createAtom({
      contentText: newText.trim(),
      contentType: newType,
      title: newTitle.trim() || undefined,
      tags: splitTags(newTags),
    })
      .then(() => {
        setNewText('')
        setNewTitle('')
        setNewTags('')
        setReloadKey((k) => k + 1)
      })
      .catch((err: Error) => setError(err.message))
  }

  function handleDelete(id: number) {
    if (!window.confirm('删除该知识原子？（逻辑删除）')) return
    deleteAtom(id)
      .then(() => setReloadKey((k) => k + 1))
      .catch((err: Error) => setError(err.message))
  }

  function startEdit(atom: AtomResponse) {
    setEditAtom(atom)
    setEditText(atom.contentText)
    setEditTitle(atom.title ?? '')
    setEditTags(atom.tags.join(', '))
  }

  function saveEdit() {
    if (!editAtom) return
    updateAtom(editAtom.id, {
      contentText: editText,
      title: editTitle,
      tags: splitTags(editTags),
    })
      .then(() => {
        setEditAtom(null)
        setReloadKey((k) => k + 1)
      })
      .catch((err: Error) => setError(err.message))
  }

  function handleExport() {
    exportAtomsFile().catch((err: Error) => setError(err.message))
  }

  function handleImportFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (!file) return
    setImportMsg('导入中…')
    importAtomsFile(file)
      .then((summary: AtomImportSummary) => {
        setImportMsg(
          `导入完成：新建 ${summary.created} 条，重复跳过 ${summary.skippedDuplicate} 条，失败 ${summary.errors.length} 条。`,
        )
        setReloadKey((k) => k + 1)
      })
      .catch((err: Error) => {
        setImportMsg(null)
        setError(err.message)
      })
      .finally(() => {
        if (fileRef.current) fileRef.current.value = ''
      })
  }

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE))

  return (
    <div className="panel">
      <form className="card form" onSubmit={handleCreate}>
        <input
          type="text"
          placeholder="标题（可选）…"
          value={newTitle}
          onChange={(e) => setNewTitle(e.target.value)}
        />
        <textarea
          placeholder="输入新的知识原子（纯文本 / Markdown）…"
          value={newText}
          onChange={(e) => setNewText(e.target.value)}
        />
        <div className="toolbar">
          <input
            type="text"
            placeholder="标签（逗号分隔，可选）…"
            value={newTags}
            onChange={(e) => setNewTags(e.target.value)}
          />
          <select value={newType} onChange={(e) => setNewType(e.target.value as ContentType)}>
            <option value="TEXT">TEXT</option>
            <option value="MARKDOWN">MARKDOWN</option>
            <option value="IMAGE_URL">IMAGE_URL</option>
          </select>
          <button className="btn primary" type="submit">
            创建原子
          </button>
        </div>
      </form>

      <div className="card toolbar">
        <input
          type="text"
          placeholder="搜索关键词…"
          value={keywordInput}
          onChange={(e) => {
            setKeywordInput(e.target.value)
            setPage(0)
          }}
        />
        <select
          value={contentType}
          onChange={(e) => {
            setContentType(e.target.value as ContentType | '')
            setPage(0)
          }}
        >
          <option value="">全部类型</option>
          <option value="TEXT">TEXT</option>
          <option value="MARKDOWN">MARKDOWN</option>
          <option value="IMAGE_URL">IMAGE_URL</option>
        </select>
        <select
          value={tagFilter}
          onChange={(e) => {
            setTagFilter(e.target.value)
            setPage(0)
          }}
        >
          <option value="">全部标签</option>
          {tags.map((t) => (
            <option key={t.name} value={t.name}>
              {t.name}（{t.count}）
            </option>
          ))}
        </select>
        <button className="btn" onClick={() => setReloadKey((k) => k + 1)}>
          刷新
        </button>
        <button className="btn" onClick={handleExport}>
          导出
        </button>
        <button className="btn" onClick={() => fileRef.current?.click()}>
          导入
        </button>
        <input
          ref={fileRef}
          type="file"
          accept=".json,application/json"
          style={{ display: 'none' }}
          onChange={handleImportFile}
        />
      </div>

      {error && <div className="error">{error}</div>}
      {importMsg && <div className="empty">{importMsg}</div>}

      <div className="card">
        {loading ? (
          <div className="empty">加载中…</div>
        ) : atoms.length === 0 ? (
          <div className="empty">暂无知识原子，先在上方创建一条吧。</div>
        ) : (
          atoms.map((atom) => (
            <div key={atom.id} className="atom-item">
              <div
                style={{ cursor: 'pointer' }}
                onClick={() => setExpandedId(expandedId === atom.id ? null : atom.id)}
              >
                {atom.title && <div className="atom-title">{atom.title}</div>}
                <div>{atom.contentText}</div>
                <div className="meta">
                  <span className="badge type">{atom.contentType}</span>
                  <span>#{atom.id}</span>
                  <span>v{atom.version}</span>
                  {atom.tags.map((tag) => (
                    <span key={tag} className="badge">
                      {tag}
                    </span>
                  ))}
                  <span>{new Date(atom.updatedAt).toLocaleString()}</span>
                </div>
              </div>
              <div className="toolbar" style={{ marginTop: 6 }}>
                <button
                  className="btn"
                  onClick={() => setExpandedId(expandedId === atom.id ? null : atom.id)}
                >
                  {expandedId === atom.id ? '收起连接' : '查看连接'}
                </button>
                <button className="btn" onClick={() => startEdit(atom)}>
                  编辑
                </button>
                <button className="btn danger" onClick={() => handleDelete(atom.id)}>
                  删除
                </button>
              </div>

              {editAtom?.id === atom.id && (
                <div className="conn-list">
                  <input
                    type="text"
                    placeholder="标题"
                    value={editTitle}
                    onChange={(e) => setEditTitle(e.target.value)}
                  />
                  <textarea value={editText} onChange={(e) => setEditText(e.target.value)} />
                  <input
                    type="text"
                    placeholder="标签（逗号分隔）"
                    value={editTags}
                    onChange={(e) => setEditTags(e.target.value)}
                  />
                  <div className="toolbar">
                    <button className="btn primary" onClick={saveEdit}>
                      保存
                    </button>
                    <button className="btn" onClick={() => setEditAtom(null)}>
                      取消
                    </button>
                  </div>
                </div>
              )}

              {expandedId === atom.id && (
                <div className="conn-list">
                  {connLoading ? (
                    <div className="empty">加载连接…</div>
                  ) : connections.length === 0 ? (
                    <div className="empty">暂无相关连接。</div>
                  ) : (
                    connections.map((c) => (
                      <div key={c.id} className="conn">
                        <span className="badge sim">{(c.similarity * 100).toFixed(1)}%</span>
                        <span>
                          <a
                            href={`#atom-${c.sourceAtomId === atom.id ? c.targetAtomId : c.sourceAtomId}`}
                            onClick={() => {
                              window.location.hash = `#atom-${
                                c.sourceAtomId === atom.id ? c.targetAtomId : c.sourceAtomId
                              }`
                            }}
                          >
                            {c.sourceAtomId === atom.id ? c.targetText : c.sourceText}
                          </a>
                          <span className="arrow"> → </span>
                          <a
                            href={`#atom-${c.sourceAtomId === atom.id ? c.sourceAtomId : c.targetAtomId}`}
                            onClick={() => {
                              window.location.hash = `#atom-${
                                c.sourceAtomId === atom.id ? c.sourceAtomId : c.targetAtomId
                              }`
                            }}
                          >
                            {c.sourceAtomId === atom.id ? c.sourceText : c.targetText}
                          </a>
                        </span>
                      </div>
                    ))
                  )}
                </div>
              )}
            </div>
          ))
        )}
      </div>

      <div className="pagination">
        <button className="btn" disabled={page === 0} onClick={() => setPage((p) => p - 1)}>
          上一页
        </button>
        <span>
          第 {page + 1} / {totalPages} 页 · 共 {total} 条
        </span>
        <button
          className="btn"
          disabled={page + 1 >= totalPages}
          onClick={() => setPage((p) => p + 1)}
        >
          下一页
        </button>
      </div>
    </div>
  )
}

