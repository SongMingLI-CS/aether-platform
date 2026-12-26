import type { ContentType } from '../types'
import type { Language, TranslationKey } from '../i18n'

export const formats: Record<ContentType, TranslationKey> = {
  TEXT: 'atoms.type.TEXT', MARKDOWN: 'atoms.type.MARKDOWN', IMAGE_URL: 'atoms.type.IMAGE_URL',
}

const dates = {
  zh: new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: 'short', day: 'numeric' }),
  en: new Intl.DateTimeFormat('en', { year: 'numeric', month: 'short', day: 'numeric' }),
}

export function NoteDate({ value, language }: { value: string; language: Language }) {
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return null
  return <time dateTime={value} title={date.toLocaleString(language)}>{dates[language].format(date)}</time>
}

// Return text nodes only. Match literally and preserve original case and line breaks.
export function Highlight({ text, query }: { text: string; query: string }) {
  const needle = query.trim()
  if (!needle) return <>{text}</>
  const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const hit = new RegExp(escaped, 'iu').exec(text)
  if (!hit) return <>{text}</>
  const start = hit.index
  // Bring deep matches into the two-line preview. Keep the original text in the reader.
  const prefix = text.slice(0, start)
  const before = prefix.length > 48 || prefix.split('\n', 3).length > 2
    ? '…' + Array.from(prefix).slice(-12).join('').replace(/\s+/g, ' ') : prefix
  return <>{before}<mark>{hit[0]}</mark>{text.slice(start + hit[0].length)}</>
}

export function NoteText({ text, query = '' }: { text: string; query?: string }) {
  const split = text.indexOf('\n')
  if (split <= 0 || split > 100 || !text.slice(0, split).trim()) {
    return <Highlight text={text} query={query} />
  }
  return <><strong><Highlight text={text.slice(0, split)} query={query} /></strong>
    <Highlight text={text.slice(split)} query={query} /></>
}
