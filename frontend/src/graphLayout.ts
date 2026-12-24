// Keep canvas math in graph units. The viewport and pointer sizes are CSS pixels.
export function shortLabel(text: string, max: number): string {
  const collapsed = text.replace(/\s+/g, ' ').trim()
  const points = Array.from(collapsed.slice(0, max * 2 + 1))
  return points.length > max ? points.slice(0, max).join('') + '…' : collapsed
}

// The graph library treats tooltip strings as HTML. Render note content as text.
export function tooltip(text: string) {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}

export function labelPlacement(
  screen: { x: number; y: number }, viewport: { width: number; height: number },
  scale: number, radius: number, textWidth: number,
) {
  const maxWidth = Math.max(1, viewport.width - 16) / scale
  const half = Math.min(maxWidth, textWidth) * scale / 2 + 8
  const center = Math.max(half, Math.min(viewport.width - half, screen.x))
  return {
    dx: (center - screen.x) / scale,
    dy: (screen.y + radius + 20 < viewport.height ? radius + 4 : -radius - 16) / scale,
    maxWidth,
  }
}

export function matchingNotes<T extends { id: number; contentText: string }>(
  notes: T[], query: string, connecting: boolean, sourceId?: number,
): T[] {
  const q = query.trim().toLowerCase()
  if (!q) return []
  const matches: T[] = []
  for (const atom of notes) {
    if (connecting && (atom.id <= 0 || atom.id === sourceId)) continue
    if ('#' + atom.id === q) return [atom]
    if (matches.length < 10 && atom.contentText.toLowerCase().includes(q)) matches.push(atom)
    if (matches.length === 10 && !q.startsWith('#')) break
  }
  return matches
}
