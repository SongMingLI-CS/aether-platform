import { useRef, useState } from 'react'
import { createAtom } from '../api'
import type { ContentType } from '../types'

type Draft = { text: string; type: ContentType; revision: number }

// Own the editor at the app level. A view change must not lose text or an
// interrupted save. Never put unsubmitted note text into shared browser storage.
export function useAtomComposer() {
  const [text, setText] = useState('')
  const [type, setType] = useState<ContentType>('TEXT')
  const [failedDrafts, setFailedDrafts] = useState<Draft[]>([])
  const [saveFailed, setSaveFailed] = useState(false)
  const [isSaving, setIsSaving] = useState(false)
  const revision = useRef(0)
  const saving = useRef(false)

  async function save() {
    if (saving.current || !text.trim() || text.length > 10000) return false
    const draft = { text, type, revision: revision.current }
    saving.current = true
    setIsSaving(true)
    setSaveFailed(false)
    try {
      await createAtom({ contentText: draft.text, contentType: draft.type })
      const unchanged = draft.revision === revision.current
      if (unchanged) setText('')
      return unchanged ? 'current' : 'edited'
    } catch {
      setSaveFailed(true)
      if (draft.revision !== revision.current) setFailedDrafts(previous => [draft, ...previous])
      return false
    } finally {
      saving.current = false
      setIsSaving(false)
    }
  }

  return {
    text, type, isSaving, saveFailed, failedDrafts, save,
    editText(value: string) { revision.current++; setText(value) },
    editType(value: ContentType) { revision.current++; setType(value) },
    dismiss(draft: Draft) { setFailedDrafts(items => items.filter(item => item !== draft)) },
  }
}

export type AtomComposer = ReturnType<typeof useAtomComposer>
