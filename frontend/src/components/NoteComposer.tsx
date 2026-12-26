import { useLayoutEffect, useRef, useState } from 'react'
import type { FormEvent, RefObject } from 'react'
import { isMacPlatform } from '../platform'
import { useSettings } from '../settings'
import type { ContentType } from '../types'
import { ExpandIcon, PlusIcon, XIcon } from './Icons'
import { formats } from './NoteText'
import type { AtomComposer } from './useAtomComposer'
import Markdown from './Markdown'
import './NoteComposer.css'

type Selection = Pick<HTMLTextAreaElement, 'selectionStart' | 'selectionEnd' | 'selectionDirection' | 'scrollTop'>

export default function NoteComposer({ composer, editorRef, onCreated }: {
  composer: AtomComposer
  editorRef: RefObject<HTMLTextAreaElement | null>
  onCreated: () => void
}) {
  const { t } = useSettings()
  const isMac = isMacPlatform()
  const shortcut = isMac ? '⌘ Enter' : 'Ctrl Enter'
  const { text: newText, type: newType, isSaving, failedDrafts, saveFailed } = composer
  const dialogRef = useRef<HTMLDialogElement>(null)
  const selection = useRef<Selection | null>(null)
  const [focused, setFocused] = useState(false)
  const [preview, setPreview] = useState(false)
  const showPreview = preview && focused && newType === 'MARKDOWN' && !!newText.trim()

  function switchMode(expand: boolean) {
    const editor = editorRef.current
    if (!editor) return
    const { selectionStart, selectionEnd, selectionDirection, scrollTop } = editor
    selection.current = { selectionStart, selectionEnd, selectionDirection, scrollTop }
    setPreview(false)
    setFocused(expand)
  }

  useLayoutEffect(() => {
    const dialog = dialogRef.current
    const viewport = window.visualViewport
    // With a software keyboard, the visible viewport can be shorter than 100dvh.
    function fit() {
      if (!viewport || !dialog) return
      dialog.style.setProperty('--visible-height', viewport.height + 'px')
      dialog.style.setProperty('--visible-top', viewport.offsetTop + 'px')
    }
    if (dialog) {
      fit()
      dialog.showModal()
      viewport?.addEventListener('resize', fit)
      viewport?.addEventListener('scroll', fit)
    }
    const editor = editorRef.current
    const pos = selection.current
    if (editor && pos) {
      editor.focus({ preventScroll: true })
      editor.setSelectionRange(pos.selectionStart, pos.selectionEnd, pos.selectionDirection)
      editor.scrollTop = pos.scrollTop
      selection.current = null
    }
    return () => {
      viewport?.removeEventListener('resize', fit)
      viewport?.removeEventListener('scroll', fit)
      dialog?.close()
    }
  }, [focused, editorRef])

  async function handleCreate(event: FormEvent) {
    event.preventDefault()
    const original = editorRef.current
    const saved = await composer.save()
    if (!saved || !editorRef.current) return
    // A slow save must not dismiss a new draft or a newly opened editor.
    if (focused && saved === 'current' && original === editorRef.current) switchMode(false)
    onCreated()
  }

  const form = (
    <form className={focused ? 'composer writing-sheet' : 'card composer'} onSubmit={handleCreate}>
      <textarea
        ref={editorRef}
        hidden={showPreview}
        rows={Math.min(6, newText.split('\n', 6).length)}
        placeholder={t(newType === 'IMAGE_URL' ? 'atoms.imagePlaceholder' : 'atoms.composer.placeholder')}
        onKeyDown={e => {
          if (e.key !== 'Enter' || !(isMac ? e.metaKey : e.ctrlKey) || e.altKey || e.shiftKey ||
              e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return
          e.preventDefault()
          if (!e.repeat) e.currentTarget.form?.requestSubmit()
        }}
        value={newText}
        aria-label={t('atoms.composer.title')}
        aria-invalid={newText.length > 10000}
        onChange={(e) => composer.editText(e.target.value)}
      />
      {showPreview && <Markdown text={newText} />}
      {!focused && (
        <button type="button" className="icon-btn expand-editor" onClick={() => switchMode(true)}
          aria-haspopup="dialog" aria-label={t('atoms.focus')} title={t('atoms.focus')}>
          <ExpandIcon />
        </button>
      )}
      <div className="form-actions">
        <select aria-label={t('atoms.composer.format')} value={newType}
          onChange={e => { setPreview(false); composer.editType(e.target.value as ContentType) }}>
          <option value="TEXT">{t(formats.TEXT)}</option>
          <option value="MARKDOWN">{t(formats.MARKDOWN)}</option>
          <option value="IMAGE_URL">{t(formats.IMAGE_URL)}</option>
        </select>
        <span className="composer-tip" role={newText.length > 10000 ? 'alert' : undefined}>
          {newText.length > 10000 && t('atoms.tooLong')} <span className="char-count">{newText.length}</span><span className="char-max"> / 10000</span>
        </span>
        <kbd className="save-keys">{shortcut}</kbd>
        <button title={shortcut} className="btn primary" type="submit" disabled={isSaving || !newText.trim() || newText.length > 10000}>
          <PlusIcon size={16} />
          {isSaving ? t('atoms.saving') : t('atoms.composer.submit')}
        </button>
      </div>
      {saveFailed && <div role="alert" className="error">{t('atoms.saveFailed')}</div>}
      {failedDrafts.map(draft => (
        <div className="recovered-draft" key={draft.revision}>
          <label>{t('atoms.earlierDraft')} · {t(formats[draft.type])}
            <textarea readOnly value={draft.text} onFocus={e => e.currentTarget.select()} />
          </label>
          <button type="button" className="btn" onClick={() =>
            composer.dismiss(draft)}>{t('atoms.copied')}</button>
        </div>
      ))}
    </form>
  )

  if (!focused) return form
  return (
    <dialog className="writing-dialog" ref={dialogRef} aria-labelledby="writing-title"
      onCancel={event => { event.preventDefault(); switchMode(false) }}>
      <header>
        <h2 id="writing-title">{t('atoms.focus')}</h2>
        {newType === 'MARKDOWN' && <div className="writing-tabs" role="group" aria-label="Markdown">
          <button className="btn ghost" type="button" aria-pressed={!showPreview} onClick={() => {
            setPreview(false)
            requestAnimationFrame(() => editorRef.current?.focus())
          }}>{t('atoms.write')}</button>
          <button className="btn ghost" type="button" aria-pressed={showPreview} disabled={!newText.trim()}
            onClick={() => setPreview(true)}>{t('atoms.preview')}</button>
        </div>}
        <button className="btn" type="button" onClick={() => switchMode(false)}>
          <XIcon size={16} />{t('atoms.collapse')}
        </button>
      </header>
      {form}
    </dialog>
  )
}
