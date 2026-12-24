import { useConnectionSelection } from './useConnectionSelection'
import CatalogueRefresh from './CatalogueRefresh'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { DragEvent as ReactDragEvent, FormEvent, MouseEvent } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import type { AtomComposer } from './useAtomComposer'
import { deleteAtom, listAtomConnections, listAtoms, ListChanged, selectedAtom } from '../api'
import { ApiError, VersionCheckUnavailable } from '../transport'
import { isConnectionUpdate } from '../sync'
import type { AtomResponse, ConnectionResponse, ContentType } from '../types'
import {
  AlertIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  LinkIcon,
  PlusIcon,
  SearchIcon,
  TrashIcon,
  XIcon,
} from './Icons'
import { useSettings } from '../settings'
import { SkeletonList } from './Skeleton'
import { EmptyState } from './EmptyState'

const PAGE_SIZE = 50

interface Snackbar {
  message: string
}

export default function AtomsView({ readOnly, composer, selectedId, onBack }: {
  readOnly: boolean
  composer: AtomComposer
  selectedId?: number
  onBack: () => void
}) {
  const { t } = useSettings()
  const [keyword, setKeyword] = useState('')
  const [debouncedKeyword, setDebouncedKeyword] = useState('')
  const [contentType, setContentType] = useState<ContentType | ''>('')
  const [atoms, setAtoms] = useState<AtomResponse[]>([])
  const detailId = selectedId === undefined ? undefined : atoms[0]?.id ?? selectedId
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [pageFailed, setPageFailed] = useState(false)
  const pageInFlight = useRef<number | null>(null)
  const pageSnapshot = useRef<string | undefined>(undefined)
  const [hasMore, setHasMore] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [reloadKey, setReloadKey] = useState(0)

  const { text: newText, type: newType, isSaving, failedDrafts, saveFailed } = composer
  const composerRef = useRef<HTMLTextAreaElement>(null)
  const [confirmDelete, setConfirmDelete] = useState<AtomResponse | null>(null)
  const deleteDialog = useRef<HTMLDialogElement>(null)
  const deleting = useRef(false)
  const [deleteBusy, setDeleteBusy] = useState(false)
  useLayoutEffect(() => {
    if (!confirmDelete) return
    const dialog = deleteDialog.current
    dialog?.showModal()
    return () => dialog?.close()
  }, [confirmDelete])

  const queryVersion = useRef(0)

  const [expandedId, setExpandedId] = useState<number | null>(null)
  const [edgeRevision, setEdgeRevision] = useState(0)
  const [connectionPage, setConnectionPage] = useState<{
    atomId: number; revision: number; rows: ConnectionResponse[] | null
  }>()
  // Only a successful read of the current row can establish an empty list.
  const connections = connectionPage?.atomId === expandedId && connectionPage.revision === edgeRevision
    ? connectionPage.rows : undefined

  const [dragId, setDragId] = useState<number | null>(null)
  const [dropTargetId, setDropTargetId] = useState<number | null>(null)

  const [snack, setSnack] = useState<Snackbar | null>(null)
  const linking = useConnectionSelection(readOnly, message => showSnack({ message }))
  const resetLink = linking.reset
  const snackTimer = useRef<number | null>(null)

  const parentRef = useRef<HTMLDivElement>(null)
  const resetScroll = useRef(false)
  const rowVirtualizer = useVirtualizer({
    count: atoms.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => 96,
    measureElement: (el: Element) => el.getBoundingClientRect().height,
    overscan: 6,
  })

  // A virtualizer can restore the previous offset when the list remounts.
  // Reset only when replacing the result set, never while appending a page.
  useLayoutEffect(() => {
    if (!loading && resetScroll.current && parentRef.current) {
      resetScroll.current = false
      rowVirtualizer.scrollToOffset(0)
    }
  }, [atoms, loading, rowVirtualizer])

  // Debounce the search box so typing doesn't fire a request per keystroke.
  useEffect(() => {
    const id = window.setTimeout(() => setDebouncedKeyword(keyword), 250)
    return () => window.clearTimeout(id)
  }, [keyword])

  useEffect(() => {
    const reload = (event: Event) => {
      if (isConnectionUpdate(event)) {
        setEdgeRevision(n => n + 1)
        return
      }
      queryVersion.current++
      setAtoms([])
      setTotal(0)
      setLoading(true)
      setExpandedId(null)
      setReloadKey(key => key + 1)
    }
    window.addEventListener('aether:mirror-updated', reload)
    return () => window.removeEventListener('aether:mirror-updated', reload)
  }, [])

  const load = useCallback(() => {
    const version = ++queryVersion.current
    resetScroll.current = true
    pageInFlight.current = null
    setPageFailed(false)
    setLoadingMore(false)
    setLoading(true)
    setError(null)
    setHasMore(false)
    setExpandedId(null)
    setAtoms([])
    setTotal(0)
    if (selectedId !== undefined) {
      void selectedAtom(selectedId)
        .then(atom => {
          if (version !== queryVersion.current) return
          setAtoms([atom])
          setExpandedId(atom.id > 0 ? atom.id : null)
          setTotal(1)
        })
        .catch(() => { if (version === queryVersion.current) setError(t('atoms.unavailable')) })
        .finally(() => { if (version === queryVersion.current) setLoading(false) })
      return
    }
    listAtoms({ page: 0, size: PAGE_SIZE, keyword: debouncedKeyword, contentType })
      .then((data) => {
        if (version !== queryVersion.current) return
        pageSnapshot.current = data.snapshot
        setAtoms(data.content)
        setTotal(data.totalElements)
        setHasMore(data.content.length < data.totalElements)
      })
      .catch((e: Error) => { if (version === queryVersion.current) setError(e.message) })
      .finally(() => { if (version === queryVersion.current) setLoading(false) })
  }, [debouncedKeyword, contentType, reloadKey, selectedId, t])

  useEffect(() => {
    resetLink()
    setConfirmDelete(null)
    setDragId(null)
    setDropTargetId(null)
    load()
  }, [load, resetLink])

  useEffect(() => {
    if (!readOnly) return
    setConfirmDelete(null)
    setDragId(null)
    setDropTargetId(null)
  }, [readOnly])

  const loadMore = useCallback(() => {
    if (selectedId !== undefined || loading || loadingMore || !hasMore) return
    const version = queryVersion.current
    // A resize and a scroll can both ask for the same page before React renders.
    if (pageInFlight.current !== null) return
    pageInFlight.current = version
    setPageFailed(false)
    setLoadingMore(true)
    const restart = () => {
      queryVersion.current++
      setReloadKey(key => key + 1)
      showSnack({ message: t('atoms.listChanged') })
    }
    const nextPage = Math.floor(atoms.length / PAGE_SIZE)
    listAtoms({ page: nextPage, size: PAGE_SIZE, keyword: debouncedKeyword, contentType })
      .then((data) => {
        if (version !== queryVersion.current) return
        const seen = new Set(atoms.map((a) => a.id))
        if (data.snapshot !== pageSnapshot.current || data.totalElements !== total ||
            data.content.some(atom => seen.has(atom.id)) || !data.content.length) {
          restart()
          return
        }
        const merged = atoms.concat(data.content)
        setAtoms(merged)
        setHasMore(merged.length < data.totalElements)
        setTotal(data.totalElements)
      })
      .catch(error => {
        if (version !== queryVersion.current) return
        if (error instanceof ListChanged) restart()
        else setPageFailed(true)
      })
      .finally(() => {
        if (pageInFlight.current === version) pageInFlight.current = null
        if (version === queryVersion.current) setLoadingMore(false)
      })
  }, [loading, loadingMore, hasMore, atoms, debouncedKeyword, contentType, selectedId, total, t])

  // A single fast jump can reach the end before the virtualizer has measured
  // the new rows. Check both the rendered range and the physical scroll offset.
  // After an error only an explicit user action may fetch this page again.
  const virtualRows = rowVirtualizer.getVirtualItems()
  const lastRendered = virtualRows.at(-1)?.index ?? -1
  useEffect(() => {
    const el = parentRef.current
    if (!el || pageFailed || !hasMore || loading || loadingMore) return
    const checkEnd = () => {
      if (lastRendered >= atoms.length - 6 || el.scrollHeight - el.clientHeight - el.scrollTop <= 96) {
        loadMore()
      }
    }
    checkEnd()
    el.addEventListener('scroll', checkEnd, { passive: true })
    return () => el.removeEventListener('scroll', checkEnd)
  }, [atoms.length, hasMore, lastRendered, loadMore, loading, loadingMore, pageFailed])

  useEffect(() => {
    const onFocusComposer = () => composerRef.current?.focus()
    window.addEventListener('aether:focus-composer', onFocusComposer)
    return () => window.removeEventListener('aether:focus-composer', onFocusComposer)
  }, [])

  useEffect(() => {
    if (expandedId == null) {
      setConnectionPage(undefined)
      return
    }
    let active = true
    const show = (rows: ConnectionResponse[] | null) => {
      if (active) setConnectionPage({ atomId: expandedId, revision: edgeRevision, rows })
    }
    void listAtomConnections(expandedId, { page: 0, size: 10 })
      .then(data => show(data.content), () => show(null))
    return () => { active = false }
  }, [expandedId, edgeRevision])

  useEffect(() => {
    return () => {
      if (snackTimer.current) window.clearTimeout(snackTimer.current)
    }
  }, [])

  function showSnack(next: Snackbar) {
    if (snackTimer.current) window.clearTimeout(snackTimer.current)
    setSnack(next)
    snackTimer.current = window.setTimeout(() => setSnack(null), 5000)
  }

  async function handleCreate(e: FormEvent) {
    e.preventDefault()
    const editor = composerRef.current
    if (!await composer.save() || !editor?.isConnected) return
    if (selectedId !== undefined) onBack()
    setReloadKey(k => k + 1)
    showSnack({ message: t('atoms.savedLocal') })
  }

  async function handleDelete(atom: AtomResponse) {
    if (readOnly || deleting.current) return
    deleting.current = true
    setDeleteBusy(true)
    setConfirmDelete(null)
    try {
      await deleteAtom(atom.id, atom.version)
      if (selectedId !== undefined) onBack()
      setExpandedId(null)
      setReloadKey(k => k + 1)
      showSnack({ message: t('snackbar.deleted') })
    } catch (error) {
      if (error instanceof ApiError && (error.code === 41200 || error.code === 40900)) {
        showSnack({ message: t('atoms.deleteConflict') })
      } else if (error instanceof VersionCheckUnavailable || (error instanceof ApiError && error.code === 42800)) {
        showSnack({ message: t('atoms.versionRequired') })
      } else {
        showSnack({ message: t('atoms.deleteUnconfirmed') })
      }
    } finally {
      deleting.current = false
      setDeleteBusy(false)
    }
  }

  function toggleExpand(id: number) {
    setExpandedId((cur) => (cur === id ? null : id))
  }

  function handleSpotlight(e: MouseEvent<HTMLDivElement>) {
    const el = e.currentTarget
    const rect = el.getBoundingClientRect()
    el.style.setProperty('--mx', `${e.clientX - rect.left}px`)
    el.style.setProperty('--my', `${e.clientY - rect.top}px`)
  }

  function handleDragStart(e: ReactDragEvent<HTMLDivElement>, atom: AtomResponse) {
    setDragId(atom.id)
    e.dataTransfer.effectAllowed = 'link'
    e.dataTransfer.setData('text/plain', String(atom.id))
  }

  function handleDragOver(e: ReactDragEvent<HTMLDivElement>, id: number) {
    if (dragId == null || dragId === id) return
    e.preventDefault()
    e.dataTransfer.dropEffect = 'link'
    setDropTargetId(id)
  }

  function handleDrop(e: ReactDragEvent<HTMLDivElement>, target: AtomResponse) {
    e.preventDefault()
    const sourceId = dragId
    setDragId(null)
    setDropTargetId(null)
    const source = atoms.find(atom => atom.id === sourceId)
    if (source) linking.reviewPair(source, target)
  }

  return (
    <div className="panel">
      <form className="card composer" onSubmit={handleCreate}>
        <div className="composer-head">
          <span className="card-title">{t('atoms.composer.title')}</span>
          <span className="composer-tip">{t('atoms.composer.tip')}</span>
        </div>
        <textarea
          ref={composerRef}
          placeholder={t('atoms.composer.placeholder')}
          value={newText}
          aria-label={t('atoms.composer.title')}
          aria-invalid={newText.length > 10000}
          onChange={(e) => composer.editText(e.target.value)}
        />
        <div className="form-actions">
          <span className="composer-tip" role={newText.length > 10000 ? 'alert' : undefined}>
            {newText.length > 10000 && t('atoms.tooLong')} {newText.length} / 10000
          </span>
          <select value={newType} onChange={(e) => composer.editType(e.target.value as ContentType)}>
            <option value="TEXT">TEXT</option>
            <option value="MARKDOWN">MARKDOWN</option>
            <option value="IMAGE_URL">IMAGE_URL</option>
          </select>
          <button className="btn primary" type="submit" disabled={isSaving || !newText.trim() || newText.length > 10000}>
            <PlusIcon size={16} />
            {isSaving ? t('atoms.saving') : t('atoms.composer.submit')}
          </button>
        </div>
        {saveFailed && <div role="alert" className="error">{t('atoms.saveFailed')}</div>}
        {failedDrafts.map(draft => (
          <div className="recovered-draft" key={draft.revision}>
            <label>{t('atoms.earlierDraft')} · {draft.type}
              <textarea readOnly value={draft.text} onFocus={e => e.currentTarget.select()} />
            </label>
            <button type="button" className="btn" onClick={() =>
              composer.dismiss(draft)}>{t('atoms.copied')}</button>
          </div>
        ))}
      </form>

      {snack && (
        <div className="snackbar" role="status">
          <span>{snack.message}</span>
          <button className="snackbar-close" onClick={() => setSnack(null)} aria-label={t('window.close')}>
            <XIcon size={14} />
          </button>
        </div>
      )}

      <div className="card toolbar">
        {detailId !== undefined ? (
          <button type="button" className="btn selected-atom" onClick={onBack}>
            <XIcon size={16} /> {detailId > 0 ? '#' + detailId : t('atoms.localOnly')} · {t('atoms.back')}
          </button>
        ) : <>
          <div className="search-field">
            <SearchIcon size={16} className="search-icon" />
            <input
              type="text"
              placeholder={t('atoms.search.placeholder')}
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
            />
          </div>
          <select
            value={contentType}
            onChange={(e) => setContentType(e.target.value as ContentType | '')}
          >
            <option value="">{t('atoms.filter.all')}</option>
            <option value="TEXT">TEXT</option>
            <option value="MARKDOWN">MARKDOWN</option>
            <option value="IMAGE_URL">IMAGE_URL</option>
          </select>
        </>}
        <CatalogueRefresh reload={() => setReloadKey(k => k + 1)} />
        <span className="count">{t('common.total', { total })}</span>
      </div>

      {!readOnly && confirmDelete && <dialog ref={deleteDialog} className="connection-dialog" aria-labelledby="delete-title"
        onCancel={() => setConfirmDelete(null)}>
        <h2 id="delete-title">{t('atoms.deleteTitle')}</h2>
        <p className="connection-preview"><strong>#{confirmDelete.id} · v{confirmDelete.version}</strong> {confirmDelete.contentText}</p>
        <p>{t('atoms.deleteEffect')}</p>
        <div className="form-actions">
          <button type="button" className="btn" onClick={() => setConfirmDelete(null)}>{t('common.cancel')}</button>
          <button type="button" className="btn danger" onClick={() => void handleDelete(confirmDelete)}>
            {t('atoms.deleteConfirm')}
          </button>
        </div>
      </dialog>}
      {linking.prompt}
      {error && (
        <div className="error" role="alert">
          <AlertIcon size={16} />
          <span>{error}</span>
        </div>
      )}

      <div className="card list virtual-card">
        {loading ? (
          <SkeletonList rows={6} />
        ) : error && !atoms.length ? null : atoms.length === 0 ? (
          <EmptyState>
            {debouncedKeyword.trim() || contentType ? (
              <>
                <span role="status">{t('atoms.noMatches')}</span>
                <button type="button" className="btn" onClick={() => {
                  setKeyword('')
                  setDebouncedKeyword('')
                  setContentType('')
                }}>{t('atoms.clearFilters')}</button>
              </>
            ) : <span>{t('atoms.empty')}</span>}
          </EmptyState>
        ) : (
          <div ref={parentRef} className="virtual-list">
            <div style={{ height: rowVirtualizer.getTotalSize(), position: 'relative', width: '100%' }}>
              {virtualRows.map((vi: { index: number; start: number }) => {
                const atom = atoms[vi.index]
                return (
                  <div
                    key={atom.id}
                    data-index={vi.index}
                    ref={rowVirtualizer.measureElement}
                    style={{
                      position: 'absolute',
                      top: 0,
                      left: 0,
                      width: '100%',
                      transform: `translateY(${vi.start}px)`,
                    }}
                  >
                    <div
                      className={`atom-item${dragId === atom.id ? ' dragging' : ''}${dropTargetId === atom.id ? ' drop-target' : ''}`}
                      draggable={!readOnly && atom.id > 0 && !linking.busy && !linking.sourceId}
                      onDragStart={(e) => handleDragStart(e, atom)}
                      onDragOver={(e) => handleDragOver(e, atom.id)}
                      onDragLeave={() => setDropTargetId((cur) => (cur === atom.id ? null : cur))}
                      onDrop={(e) => handleDrop(e, atom)}
                      onDragEnd={() => setDragId(null)}
                      onMouseMove={handleSpotlight}
                    >
                      <div className="atom-main">
                        <button
                          type="button"
                          className="atom-body"
                          disabled={atom.id < 0}
                          onClick={() => toggleExpand(atom.id)}
                          title={expandedId === atom.id ? t('atoms.collapseConnections') : t('atoms.viewConnections')}
                        >
                          <div className="atom-content">{atom.contentText}</div>
                          <div className="meta">
                            <span className="badge type">{atom.contentType}</span>
                            <span className="meta-item mono">{atom.id > 0 ? '#' + atom.id : t('atoms.localOnly')}</span>
                            <span className="meta-item mono">v{atom.version}</span>
                            <span className="meta-item">{new Date(atom.updatedAt).toLocaleString()}</span>
                          </div>
                        </button>
                        {atom.id > 0 && <div className="atom-actions">
                          {selectedId === undefined && <button type="button" className="btn ghost link-atom"
                            disabled={readOnly || linking.busy || linking.sourceId === atom.id}
                            aria-pressed={linking.sourceId === atom.id}
                            onClick={() => linking.pick(atom)}>
                            <LinkIcon size={16} />
                            {linking.sourceId && linking.sourceId !== atom.id ? t('connections.pick') : t('connections.start')}
                          </button>}
                          <button type="button" className="btn ghost" aria-expanded={expandedId === atom.id}
                            onClick={() => toggleExpand(atom.id)}>
                            {expandedId === atom.id ? <ChevronUpIcon size={16} /> : <ChevronDownIcon size={16} />}
                            {expandedId === atom.id ? t('atoms.collapse') : t('atoms.viewConnections')}
                          </button>
                          <button
                            className="btn danger square"
                            disabled={readOnly || deleteBusy || linking.busy}
                            onClick={() => setConfirmDelete(atom)}
                            title={t('common.delete')}
                            aria-label={t('common.delete')}
                          >
                            <TrashIcon size={16} />
                          </button>
                        </div>}
                      </div>
                      {expandedId === atom.id && (
                        <div className="conn-list">
                          {connections === undefined ? (
                            <div className="empty">{t('atoms.loadingConnections')}</div>
                          ) : connections === null ? (
                            <div className="error">
                              <span role="alert">{t('atoms.connectionsFailed')}</span>
                              <button type="button" className="btn" onClick={() => setEdgeRevision(n => n + 1)}>
                                {t('atoms.retryConnections')}
                              </button>
                            </div>
                          ) : connections.length === 0 ? (
                            <div className="empty">{t('atoms.noConnections')}</div>
                          ) : (
                            connections.map((c) => (
                              <div key={c.id} className="conn">
                                <span className="badge sim">{(c.similarity * 100).toFixed(1)}%</span>
                                <span className="conn-path">
                                  <span>{c.sourceAtomId === atom.id ? c.targetText : c.sourceText}</span>
                                  <span className="arrow">→</span>
                                  <span>{c.sourceAtomId === atom.id ? c.sourceText : c.targetText}</span>
                                </span>
                              </div>
                            ))
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
            {loadingMore && <div className="load-more" role="status">{t('common.loading')}</div>}
            {pageFailed && (
              <div className="load-more" role="alert">
                <span>{t('atoms.pageFailed')} </span>
                <button type="button" className="btn" onClick={loadMore}>{t('atoms.retryPage')}</button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
