import { useLayoutEffect, useRef } from 'react'
import type { ReactNode } from 'react'
import { XIcon } from './Icons'
import { useSettings } from '../settings'

export default function PreferencesDialog({ title, children, onClose }: {
  title: string
  children: ReactNode
  onClose: () => void
}) {
  const { t } = useSettings()
  const ref = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])

  return (
    <div className="overlay">
      <dialog className="settings" ref={ref} role="dialog" aria-labelledby="preferences-title"
        onCancel={onClose}
        onClick={event => {
          if (event.target !== event.currentTarget) return
          const box = event.currentTarget.getBoundingClientRect()
          if (event.clientX < box.left || event.clientX > box.right ||
              event.clientY < box.top || event.clientY > box.bottom) onClose()
        }}>
        <div className="settings-head">
          <h2 id="preferences-title">{title}</h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label={t('settings.close')}>
            <XIcon />
          </button>
        </div>
        {children}
      </dialog>
    </div>
  )
}
