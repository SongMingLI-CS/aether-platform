import assert from 'node:assert/strict'
import test from 'node:test'
import { graphTitle, labelPlacement, matchingNotes, shortLabel, tooltip } from '../src/graphLayout.ts'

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
