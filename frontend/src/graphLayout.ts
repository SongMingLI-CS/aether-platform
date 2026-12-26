// Keep canvas math in graph units. The viewport and pointer sizes are CSS pixels.
export function shortLabel(text: string, max: number): string {
  const collapsed = text.replace(/\s+/g, ' ').trim()
  const points = Array.from(collapsed.slice(0, max * 2 + 1))
  return points.length > max ? points.slice(0, max).join('') + '…' : collapsed
}

// A note's first nonempty line is the title. The tooltip keeps the entire body.
export function graphTitle(text: string, max: number): string {
  const line = text.trimStart().split(/[\r\n]/, 1)[0]
  return shortLabel(line.replace(/^#{1,6}\s+/, ''), max)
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

type Point = { x: number; y: number }

// Use a small screen-space occupancy grid, independent of graph zoom or device
// pixel ratio. Reuse it between frames instead of comparing every pair of notes.
export function labelFrame(viewport: { width: number; height: number }) {
  const { width, height } = viewport
  const cell = Math.max(3, Math.ceil(Math.max(width, height) / 1024))
  const cols = Math.ceil(width / cell)
  const rows = Math.ceil(height / cell)
  const used = new Uint8Array(cols * rows)

  function occupy(left: number, top: number, right: number, bottom: number, force = false) {
    const x0 = Math.max(0, Math.floor(left / cell))
    const x1 = Math.min(cols, Math.ceil(right / cell))
    const y0 = Math.max(0, Math.floor(top / cell))
    const y1 = Math.min(rows, Math.ceil(bottom / cell))
    if (x0 >= x1 || y0 >= y1) return false
    if (!force) {
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) if (used[y * cols + x]) return false
      }
    }
    for (let y = y0; y < y1; y++) used.fill(1, y * cols + x0, y * cols + x1)
    return true
  }

  function reserveNode({ x, y }: Point, r: number) {
    occupy(x - r, y - r, x + r, y + r, true)
  }

  function place(p: Point, scale: number, radius: number, textWidth: number, priority = false) {
    const preferred = labelPlacement(p, viewport, scale, radius, textWidth)
    const half = Math.min(textWidth, preferred.maxWidth) * scale / 2
    const center = p.x + preferred.dx * scale
    const gap = radius + 5
    const below = p.y + gap
    const above = p.y - gap - 12

    function tryPosition(x: number, y: number, force = false) {
      if (x - half < 3 || x + half > width - 3 || y < 2 || y + 12 > height - 2) return
      if (occupy(x - half - 1, y - 1, x + half + 1, y + 13, force)) {
        return { dx: (x - p.x) / scale, dy: (y - p.y) / scale, maxWidth: preferred.maxWidth }
      }
    }

    // Prefer a nearby alternative over shrinking the type. Hover or a search
    // selection must still reveal the title when there is no free space.
    const left = Math.max(8 + half, p.x - half)
    const right = Math.min(width - 8 - half, p.x + half)
    // When two dots are side by side, leaving the space above them open
    // lets the dot nearest the edge keep a title even on a narrow phone.
    return tryPosition(center, below)
      ?? tryPosition(p.x + gap + half, p.y - 6) ?? tryPosition(p.x - gap - half, p.y - 6)
      ?? tryPosition(center, above)
      ?? tryPosition(left, below) ?? tryPosition(right, below)
      ?? tryPosition(left, above) ?? tryPosition(right, above)
      ?? tryPosition(center, above - 8) ?? tryPosition(center, below + 8)
      ?? (priority ? tryPosition(center, preferred.dy > 0 ? below : above, true) : undefined)
  }
  return { reset: () => used.fill(0), reserveNode, place }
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

// A tall chain often occupies a narrow strip in a landscape canvas. Apply one
// rigid quarter turn at initial layout only. Preserve all distances, velocities,
// manual choices and fixed positions. The orientation stays stable while moving.
type MovablePoint = { x?: number; y?: number; vx?: number; vy?: number; fx?: number | null; fy?: number | null }

export function orientGraph(nodes: MovablePoint[], viewport: { width: number; height: number }) {
  const { width, height } = viewport
  if (nodes.length < 2 || nodes.length > 80 || Math.min(width, height) < 1) return
  let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity
  for (const node of nodes) {
    const { x, y } = node
    if (x == null || y == null || !Number.isFinite(x) || !Number.isFinite(y) ||
      node.fx != null || node.fy != null) return
    left = Math.min(left, x)
    right = Math.max(right, x)
    top = Math.min(top, y)
    bottom = Math.max(bottom, y)
  }
  const spanX = right - left
  const spanY = bottom - top
  const fitsBetter = (width > height * 1.2 && spanY > spanX * 1.25) ||
    (height > width * 1.2 && spanX > spanY * 1.25)
  if (!fitsBetter) return
  for (const node of nodes) {
    const x = node.x
    const vx = node.vx
    node.x = -node.y!
    node.y = x
    node.vx = -(node.vy ?? 0)
    node.vy = vx ?? 0
  }
}
