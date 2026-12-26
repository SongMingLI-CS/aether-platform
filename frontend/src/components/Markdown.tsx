import type { ReactNode } from 'react'
import './Markdown.css'

// A small text-only subset. HTML, URLs and image references stay literal.
// No HTML injection, embedded media, network fetches or recursive parsing.
function inline(text: string) {
  return text.split(/(`[^`\n]+`|\*\*[^*\n]+\*\*)/g).map((part, index) => {
    if (index % 2 === 0) return part
    return part.startsWith('`')
      ? <code key={index}>{part.slice(1, -1)}</code>
      : <strong key={index}>{part.slice(2, -2)}</strong>
  })
}

export default function Markdown({ text }: { text: string }) {
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  const blocks: ReactNode[] = []
  const bullet = /^[-*+] +(.+)$/
  const ordered = /^(\d{1,6})[.)] +(.+)$/
  const quote = /^> ?(.*)$/
  const heading = /^(#{1,3}) +(.+)$/
  const fence = /^```[^`]*$/

  for (let i = 0; i < lines.length;) {
    const start = i
    const line = lines[i++]
    if (!line.trim()) continue
    const title = heading.exec(line)
    if (fence.test(line)) {
      while (i < lines.length && lines[i].trimEnd() !== '```') i++
      blocks.push(<pre key={start}><code>{lines.slice(start + 1, i).join('\n')}</code></pre>)
      i++
    } else if (title) {
      const Tag = title[1].length === 1 ? 'h2' : title[1].length === 2 ? 'h3' : 'h4'
      blocks.push(<Tag key={start}>{inline(title[2])}</Tag>)
    } else if (quote.test(line)) {
      while (i < lines.length && quote.test(lines[i])) i++
      const body = lines.slice(start, i).map(s => s.replace(/^> ?/, '')).join('\n')
      blocks.push(<blockquote key={start}>{inline(body)}</blockquote>)
    } else if (bullet.test(line) || ordered.test(line)) {
      const numbered = ordered.exec(line)
      const pattern = numbered ? ordered : bullet
      while (i < lines.length && pattern.test(lines[i])) i++
      const items = lines.slice(start, i).map((s, n) =>
        <li key={n}>{inline(s.replace(pattern, numbered ? '$2' : '$1'))}</li>)
      blocks.push(numbered
        ? <ol key={start} start={Number(numbered[1])}>{items}</ol>
        : <ul key={start}>{items}</ul>)
    } else {
      while (i < lines.length && lines[i].trim() &&
        ![heading, bullet, ordered, quote, fence].some(pattern => pattern.test(lines[i]))) i++
      blocks.push(<p key={start}>{inline(lines.slice(start, i).join('\n'))}</p>)
    }
  }
  return <div className="markdown">{blocks}</div>
}
