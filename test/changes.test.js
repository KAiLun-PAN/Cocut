import test from 'node:test'
import assert from 'node:assert/strict'
import { combineDraft, captionsFor } from '../public/changes.js'

test('combine concurrent human captions and MCP placements without mutating the base', () => {
  const a = { id: 'a', at: 0, track: 'a2', frames: 30 }
  const b = { id: 'b', at: 30, track: 'v2', frames: 22 }
  const base = { edits: { 1: 'one' }, layers: [a], burn: true }
  const mine = { ...base, edits: { 1: 'one', 2: 'two' }, layers: [{ ...a, frames: 24 }] }
  const other = { ...base, edits: { 1: 'first' }, layers: [a, b], pace: 'gentle' }
  const { options, conflicts } = combineDraft(base, mine, other)
  assert.deepEqual(conflicts, [])
  assert.deepEqual(options.edits, { 1: 'first', 2: 'two' })
  assert.equal(options.layers[0].frames, 24)
  assert.deepEqual(options.layers[1], b)
  assert.equal(options.pace, 'gentle')
  options.layers[0].frames = 40
  assert.equal(base.layers[0].frames, 30)
  assert.equal(mine.layers[0].frames, 24)
})
test('an overlapping change to the same clip, primary order or caption requires a decision', () => {
  const a = { id: 'a', at: 12, track: 'v3', frames: 20 }
  const base = { layers: [a], edits: { 1: 'one' } }
  const mine = { primary: [{ id: 'p', from: 2, to: 5 }], edits: { 1: '' }, burn: false }
  const other = {
    primary: [{ id: 'p', from: 1, to: 5 }],
    edits: { 1: 'A', 2: 'B' },
    layers: [{ ...a, at: 26 }],
  }
  const local = combineDraft(base, mine, other)
  assert.equal(local.conflicts.length, 3)
  assert.equal(local.options.layers, undefined)
  assert.deepEqual(local.options.edits, { 1: '', 2: 'B' })
  assert.deepEqual(local.options.primary, mine.primary)
  const remote = combineDraft(base, mine, other, 'other')
  assert.deepEqual(remote.options, { ...other, burn: false })
})
test('live captions follow repeated and trimmed spans and allow blank corrections', () => {
  const analysis = {
    meta: { fps: 24 },
    cues: [
      { id: 1, text: 'A', start: 0, end: 2 },
      { id: 2, text: 'B', start: 2, end: 3 },
    ],
  }
  const spans = [
    { from: 24, to: 72, at: 0 },
    { from: 0, to: 24, at: 48 },
  ]
  assert.deepEqual(captionsFor(analysis, spans, { edits: { 1: '新字幕', 2: '' } }), [
    { id: 1, text: '新字幕', start: 0, end: 1 },
    { id: 1, text: '新字幕', start: 2, end: 3 },
  ])
})

test('an independent level adjustment survives a timing change and an explicit timing decision', () => {
  for (const [track, field] of [
    ['a3', 'gain'],
    ['v2', 'opacity'],
  ]) {
    const clip = {
      id: 'feature',
      asset: 'a',
      revision: 2,
      track,
      at: 66,
      from: 0,
      frames: 42,
      [field]: 0.58,
    }
    const patch = (updates) => ({ layers: [{ ...clip, ...updates }] })
    const merge = (mine, other, prefer) => combineDraft(patch({}), patch(mine), patch(other), prefer)
    const level = { [field]: 0.42 }
    for (const res of [merge(level, { at: 291 }), merge({ at: 291 }, level)]) {
      assert.deepEqual(res.conflicts, [])
      assert.deepEqual(res.options, patch({ ...level, at: 291 }))
    }
    const choice = merge({ ...level, at: 60 }, { at: 291 }, 'other')
    assert.equal(choice.conflicts.length, 1)
    assert.deepEqual(choice.options, patch({ ...level, at: 291 }))
    const both = merge(level, { [field]: 0.27, frames: 40 })
    assert.equal(both.conflicts.length, 1)
    assert.match(both.conflicts[0], /音量|不透明度/)
    assert.equal(both.differences[0].other, 0.27)
    assert.deepEqual(both.options, patch({ ...level, frames: 40 }))
    assert.equal(merge(level, { revision: 3 }).conflicts.length, 1)
    assert.equal(merge(level, { asset: 'c' }).conflicts.length, 1)
    assert.equal(merge({ at: 91 }, { at: 70, frames: 38, from: 4 }).conflicts.length, 1)
  }
})
