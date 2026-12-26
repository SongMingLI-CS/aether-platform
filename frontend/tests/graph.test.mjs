import assert from 'node:assert/strict'
import test from 'node:test'
import { graphTitle, labelFrame, labelPlacement, matchingNotes, orientGraph, shortLabel, tooltip } from '../src/graphLayout.ts'

test('two endpoints can be distinguished by note number even after ten text matches', () => {
  const notes = Array.from({ length: 15 }, (_, i) => ({ id: i + 1, contentText: 'Matrix #15' }))
  notes.unshift({ id: -1, contentText: 'Matrix' })
  assert.deepEqual(matchingNotes(notes, '  ', false), [])
  assert.equal(matchingNotes(notes, 'matriX', false)[0].id, -1)
  assert.deepEqual(matchingNotes(notes, '#15', true, 1), [notes[15]])
  assert.equal(matchingNotes(notes, 'matrix', true, 1).length, 10)
  assert.equal(matchingNotes(notes, 'matrix', true, 1)[0].id, 2)
  assert.deepEqual(matchingNotes(notes, '#1', true, 1).some(n => n.id === 1), false)
})

test('canvas labels preserve surrogate pairs and tooltip markup stays literal', () => {
  assert.equal(shortLabel(' 甲  🐾\n乙 ', 3), '甲 🐾…')
  assert.equal(shortLabel(' 甲  🐾 ', 3), '甲 🐾')
  assert.equal(tooltip('a < b & c > d'), 'a &lt; b &amp; c &gt; d')
})

test('labels remain inside the viewport at the zoom limits and near each edge', () => {
  for (const width of [276, 364, 720, 1316]) {
    for (const scale of [0.3, 1, 2.5, 8]) {
      for (const x of [0, 20, width / 2, width - 4, width]) {
        for (const y of [0, 120, 230, 240]) {
          for (const textWidth of [98 / scale, 600 / scale]) {
            const p = labelPlacement({ x, y }, { width, height: 240 }, scale, 12, textWidth)
            const left = x + scale * (p.dx - Math.min(p.maxWidth, textWidth) / 2)
            const right = x + scale * (p.dx + Math.min(p.maxWidth, textWidth) / 2)
            assert(left >= 7.99 && right <= width - 7.99)
            assert(y + scale * p.dy >= 0 && y + scale * p.dy + 12 <= 240)
          }
        }
      }
    }
  }
})

test('graph titles use a short first line without running into the next paragraph', () => {
  assert.equal(graphTitle('  声音地图 · 桥下\r\n沿河向东，回声变轻。', 18), '声音地图 · 桥下')
  assert.equal(graphTitle('\n   ## 观察计划\n正文', 10), '观察计划')
  assert.equal(graphTitle('甲🐾乙丙', 3), '甲🐾乙…')
  assert.equal(graphTitle('#15 号笔记\n第一段', 12), '#15 号笔记')
  assert.equal(graphTitle(' \n  ', 10), '')
})

// Canvas coordinates in draw order from narrow screens, including a shorter landscape canvas.
const smallGraphs = [
  [366, 410, [[107, 169, 7, 85], [68, 176, 7, 85], [95, 210, 8, 108],
    [98, 254, 7, 86], [98, 295, 5, 63], [299, 294, 4, 104]]],
  [364, 460, [[299.6, 292.9, 4, 98], [100, 293.9, 5.4, 60], [108.1, 168.6, 6.8, 82],
    [98.2, 253.6, 6.8, 82], [68.4, 175.6, 6.8, 82], [94.7, 209.1, 8.2, 103.8]]],
  [294, 238, [[230.5, 163.4, 4, 98], [88.5, 164.1, 5.4, 60], [94.3, 75, 6.8, 82],
    [87.2, 135.4, 6.8, 82], [66, 80, 6.8, 82], [84.7, 103.8, 8.2, 103.8]]],
]

for (const [width, height, coords] of smallGraphs) {
  test(`crowded titles in ${width}×${height} avoid nearby dots and other titles`, () => {
    const view = { width, height }
    const points = coords.map(([x, y, r, width]) => ({ x, y, r, width }))
    for (const scale of [0.55, 1, 2.5, 8]) {
      const frame = labelFrame(view)
      for (const p of points) frame.reserveNode(p, p.r)
      const rects = []
      for (const p of points) {
        const place = frame.place(p, scale, p.r, p.width / scale)
        assert(place, 'the six sample notes fit on screen')
        const left = p.x + place.dx * scale - p.width / 2, top = p.y + place.dy * scale
        const right = left + p.width, bottom = top + 12
        assert(left >= 3 && right <= view.width - 3 && top >= 2 && bottom <= view.height - 2)
        for (const r of rects) assert(right <= r.left || left >= r.right || bottom <= r.top || top >= r.bottom)
        for (const q of points) assert(right <= q.x - q.r || left >= q.x + q.r || bottom <= q.y - q.r || top >= q.y + q.r)
        rects.push({ left, top, right, bottom })
      }
    }
  })
}

test('a dense region can hide extra titles until the next frame, while focused titles stay visible', () => {
  const frame = labelFrame({ width: 280, height: 240 })
  const p = { x: 136, y: 121 }
  frame.reserveNode(p, 9)
  const first = frame.place(p, 1, 9, 99)
  assert(first)
  const placements = Array.from({ length: 12 }, () => frame.place(p, 1, 9, 99))
  assert(placements.some(pos => !pos))
  assert(frame.place(p, 1, 9, 99, true))
  frame.reset()
  frame.reserveNode(p, 9)
  assert.deepEqual(frame.place(p, 1, 9, 99), first)
})

test('titles at opposite corners stay readable after panning and zooming', () => {
  for (const scale of [0.55, 1, 2.5, 8]) {
    const frame = labelFrame({ width: 276, height: 240 })
    const corners = [{x: 0, y: 0}, {x: 276, y: 240}]
    for (const p of corners) frame.reserveNode(p, 14)
    for (const p of corners) {
      const pos = frame.place(p, scale, 14, 520 / scale)
      assert(pos)
      const x = p.x + scale * pos.dx, y = p.y + scale * pos.dy
      assert(x >= pos.maxWidth * scale / 2 - 0.01 && x + scale * pos.maxWidth / 2 <= 276.01)
      assert(y >= 0 && y + 12 <= 240)
    }
  }
})

test('a small graph uses the long side of the viewport without stretching its edges', () => {
  const nodes = [{ x: -2, y: 3, vx: 1, vy: 2 }, { x: 4, y: 47, vx: -3, vy: -4 }]
  const distance = () => Math.hypot(nodes[0].x - nodes[1].x, nodes[0].y - nodes[1].y)
  const before = distance()
  orientGraph(nodes, { width: 840, height: 360 })
  assert.deepEqual(nodes[0], { x: -3, y: -2, vx: -2, vy: 1 })
  assert.equal(distance(), before)
  const aligned = structuredClone(nodes)
  orientGraph(nodes, { width: 840, height: 360 })
  assert.deepEqual(nodes, aligned)
  orientGraph(nodes, { width: 320, height: 560 })
  assert(Math.abs(nodes[0].y - nodes[1].y) > Math.abs(nodes[0].x - nodes[1].x))
  assert.equal(distance(), before)
})

test('keep anchored, incomplete and square layouts in their original orientation', () => {
  for (const extra of [{ x: 9, y: 300, fx: 9 }, { y: 300 }, { x: 4, y: 300, fy: 300 }]) {
    const nodes = [{ x: 1, y: 1 }, extra]
    const original = structuredClone(nodes)
    orientGraph(nodes, { width: 900, height: 220 })
    assert.deepEqual(nodes, original)
  }
  const nodes = [{ x: 2, y: 4 }, { x: 4, y: 100 }]
  const before = structuredClone(nodes)
  orientGraph(nodes, { width: 500, height: 500 })
  assert.deepEqual(nodes, before)
})
