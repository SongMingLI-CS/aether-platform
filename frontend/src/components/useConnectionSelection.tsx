import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { connectAtoms } from '../api'
import { useSettings } from '../settings'
import type { AtomResponse } from '../types'

function preview(atom: AtomResponse) {
  const text = Array.from(atom.contentText.trim())
  return <p className="connection-preview"><strong>#{atom.id}</strong> {text.slice(0, 100).join('')}{text.length > 100 ? '…' : ''}</p>
}

export function useConnectionSelection(readOnly: boolean, onResult: (message: string) => void) {
  const { t } = useSettings()
  const [source, setSource] = useState<AtomResponse | null>(null)
  const [target, setTarget] = useState<AtomResponse | null>(null)
  const [busy, setBusy] = useState(false)
  const sending = useRef(false)
  const title = useId()
  const dialog = useRef<HTMLDialogElement>(null)
  const reset = useCallback(() => {
    setSource(null)
    setTarget(null)
  }, [])

  useEffect(() => { if (readOnly) reset() }, [readOnly, reset])

  useLayoutEffect(() => {
    if (!target) return
    const el = dialog.current
    el?.showModal()
    return () => el?.close()
  }, [target])

  useEffect(() => {
    if (!source || target) return
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !document.querySelector('dialog[open]')) reset()
    }
    window.addEventListener('keydown', escape)
    return () => window.removeEventListener('keydown', escape)
  }, [source, target, reset])

  function pick(atom: AtomResponse) {
    if (readOnly || sending.current || target || atom.id <= 0 || atom.id === source?.id) return
    if (source) setTarget(atom)
    else setSource(atom)
  }

  function reviewPair(from: AtomResponse, to: AtomResponse) {
    if (readOnly || sending.current || source || target || from.id <= 0 || to.id <= 0 || from.id === to.id) return
    setSource(from)
    setTarget(to)
  }

  async function submit(from: number, to: number) {
    if (readOnly || sending.current || from <= 0 || to <= 0 || from === to) return
    sending.current = true
    setBusy(true)
    reset()
    try {
      await connectAtoms(from, to)
      onResult(t('connections.created'))
    } catch {
      onResult(t('connections.unverified'))
    } finally {
      sending.current = false
      setBusy(false)
    }
  }

  const prompt = !readOnly && source && (
    <div className="card connection-pick">
      <span role="status">{t('connections.source', { id: source.id })}</span>
      <button type="button" className="btn" onClick={reset}>{t('common.cancel')}</button>
      {target && <dialog ref={dialog} className="connection-dialog" aria-labelledby={title} onCancel={reset}>
        <h2 id={title}>{t('connections.review')}</h2>
        {preview(source)}
        {preview(target)}
        <div className="form-actions">
          <button type="button" className="btn" onClick={reset}>{t('common.cancel')}</button>
          <button type="button" className="btn primary" onClick={() => void submit(source.id, target.id)}>
            {t('connections.submit')}
          </button>
        </div>
      </dialog>}
    </div>
  )
  return { sourceId: source?.id, busy, pick, reset, reviewPair, prompt }
}
