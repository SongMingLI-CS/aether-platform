import { useEffect, useRef, useState } from 'react'
import { bindDraft, dismissDeletion, pull, retryDeletion, subscribe, type SyncSnapshot } from '../sync'
import { useSettings } from '../settings'
import type { LocalMutation, PendingDelete } from '../localdb'
import type { TranslationKey } from '../i18n'

const labels: Record<LocalMutation['state'], TranslationKey> = {
  ready: 'sync.ready', verify: 'sync.verify', unbound: 'sync.unbound',
  rejected: 'sync.rejected', legacy: 'sync.legacy',
}

export default function SyncStatus({ notice }: { notice: string | null }) {
  const readOnly = notice !== null
  const { t } = useSettings()
  const [snap, setSnap] = useState<SyncSnapshot>({
    status: 'idle', pending: 0, lastSyncAt: null, items: [], deletions: [], library: null,
  })
  const [actionError, setActionError] = useState(false)
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => subscribe(setSnap), [])

  const [confirmKey, setConfirmKey] = useState<string | null>(null)
  const reviewing = useRef(false)
  const [busy, setBusy] = useState(false)
  async function review(row: PendingDelete, retry: boolean) {
    if (readOnly || reviewing.current) return
    reviewing.current = true
    setBusy(true)
    setConfirmKey(null)
    setActionError(false)
    try {
      if (retry) await retryDeletion(row)
      else await dismissDeletion(row)
    } catch {
      setActionError(true)
    } finally {
      reviewing.current = false
      setBusy(false)
    }
  }

  const manual = snap.deletions.length > 0 || snap.items.some(item => ['legacy', 'unbound', 'rejected'].includes(item.state))
  const retryAt = snap.items.reduce((time, row) => row.state === 'verify' && row.throttled
    ? Math.max(time, row.nextAttemptAt ?? 0) : time, 0)
  const throttled = retryAt > Date.now()
  let label: string
  let dotClass = 'dot pending'
  if (snap.status === 'changed') {
    label = t('sync.changed')
    dotClass = 'dot bad'
  } else if (snap.status === 'offline') {
    label = snap.pending ? t('sync.offlinePending', { n: snap.pending }) : t('sync.offline')
    dotClass = 'dot bad'
  } else if (snap.status === 'syncing') {
    label = t('sync.syncing')
  } else if (snap.status === 'error') {
    label = t('sync.error')
    dotClass = 'dot bad'
  } else if (snap.pending) {
    label = t(manual ? 'sync.manual' : 'sync.pending', { n: snap.pending })
  } else if (!snap.lastSyncAt) {
    label = t('sync.never')
  } else {
    label = t('sync.synced')
    dotClass = 'dot ok'
  }

  return (
    <>
      <button type="button" className="status sync-toggle" title={t('sync.details')} aria-haspopup="dialog"
        onClick={() => { setActionError(false); dialog.current?.showModal() }}>
        <span className={dotClass} />
        <span aria-live="polite">{label}</span>
      </button>
      <dialog ref={dialog} className="settings sync-dialog" aria-labelledby="sync-title" onClose={() => setConfirmKey(null)}>
        <div className="settings-head">
          <h2 id="sync-title">{t('sync.details')}</h2>
          <button className="btn" onClick={() => dialog.current?.close()}>{t('settings.close')}</button>
        </div>
        <p role="status">{label}</p>
        <p className="setting-desc">{snap.lastSyncAt
          ? t('sync.last', { time: new Date(snap.lastSyncAt).toLocaleString() }) : t('sync.never')}</p>
        {snap.library && <p className="setting-desc mono">{snap.library.libraryId} · {snap.library.epoch}</p>}
        <p className="setting-desc">{t('sync.onlineOnly')}</p>
        {notice && <p className="error" role="status">{notice}</p>}
        {throttled && snap.status !== 'changed' && <p role="status" className="setting-desc">
          {t('sync.throttled', { time: new Date(retryAt).toLocaleString() })}
        </p>}
        {actionError && <p className="error" role="alert">{t('sync.actionError')}</p>}
        <button className="btn primary" disabled={busy || snap.status === 'syncing'}
          onClick={() => { setActionError(false); void pull() }}>{t('sync.retry')}</button>
        {snap.status !== 'changed' && snap.deletions.map(row => (
          <section className="recovered-draft pending-deletion" key={row.operationId}>
            <strong>{t('sync.deletion', { id: row.id, version: row.version })}</strong>
            <p className="setting-desc">{t('sync.deletionHelp')}</p>
            <p className="setting-desc mono">{row.operationId}</p>
            {confirmKey === row.operationId && <p role="alert">{t('sync.retryWarning', { id: row.id })}</p>}
            <div className="form-actions">
              {confirmKey === row.operationId ? <>
                <button className="btn" onClick={() => setConfirmKey(null)}>{t('common.cancel')}</button>
                <button className="btn danger" disabled={readOnly || busy || snap.status === 'syncing'}
                  onClick={() => void review(row, true)}>{t('atoms.deleteConfirm')}</button>
              </> : <>
                <button className="btn" disabled={readOnly || busy || snap.status === 'syncing'}
                  onClick={() => void review(row, false)}>{t('sync.dismissDelete')}</button>
                <button className="btn danger" disabled={readOnly || busy || snap.status === 'syncing'}
                  onClick={() => setConfirmKey(row.operationId)}>{t('sync.retryDelete')}</button>
              </>}
            </div>
          </section>
        ))}
        {snap.status !== 'changed' && snap.items.map(item => (
          <section className="recovered-draft" key={item.id}>
            <strong>{t(labels[item.state])}</strong>
            <p className="setting-desc">#{item.id} · {item.kind}</p>
            {item.state !== 'legacy' && !throttled && item.nextAttemptAt && (
              <p className="setting-desc">{t('sync.next', { time: new Date(item.nextAttemptAt).toLocaleTimeString() })}</p>
            )}
            {item.kind === 'CREATE_ATOM' && (
              <textarea aria-label={t('sync.original')} readOnly value={item.payload.contentText}
                onFocus={event => event.currentTarget.select()} />
            )}
            {item.state === 'unbound' && snap.library && (
              <button className="btn" disabled={snap.status !== 'idle'} onClick={() => {
                setActionError(false)
                void bindDraft(item.id).catch(() => setActionError(true))
              }}>{t('sync.bind')}</button>
            )}
          </section>
        ))}
      </dialog>
    </>
  )
}
