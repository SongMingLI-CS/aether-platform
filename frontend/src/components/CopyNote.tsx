import { useLayoutEffect, useRef, useState } from 'react'
import { useSettings } from '../settings'
import { CheckIcon, CopyIcon } from './Icons'

export function CopyNote({ text }: { text: string }) {
  const { t } = useSettings()
  const [copied, setCopied] = useState(false)
  const [manual, setManual] = useState(false)
  const dialogRef = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    if (manual) {
      const dialog = dialogRef.current!
      dialog.showModal()
      dialog.querySelector('textarea')?.select()
      return () => dialog.close()
    }
  }, [manual])

  async function copy() {
    try {
      await navigator.clipboard.writeText(text)
      setCopied(true)
    } catch {
      setManual(true)
    }
  }

  return <>
    <button type="button" className="btn ghost square" title={t('atoms.copy')}
      aria-label={copied ? t('atoms.copiedNote') : t('atoms.copy')} onBlur={() => setCopied(false)}
      onClick={() => { void copy() }}>
      {copied ? <CheckIcon /> : <CopyIcon />}
    </button>
    {manual && <dialog ref={dialogRef} className="connection-dialog manual-copy"
      aria-labelledby="manual-copy-title" onCancel={() => setManual(false)}>
      <h2 id="manual-copy-title">{t('atoms.manualCopy')}</h2>
      <textarea readOnly rows={8} aria-label={t('atoms.source')} value={text} onFocus={e => e.currentTarget.select()} />
      <button type="button" className="btn" onClick={() => setManual(false)}>{t('window.close')}</button>
    </dialog>}
  </>
}
