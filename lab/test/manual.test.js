import test from 'node:test'
import assert from 'node:assert/strict'
import { gesture, manualOptions, historyStep } from '../manual.js'
import { captionsFor } from '../../public/changes.js'
import { dragPlan, dragFrames, change, selection } from '../web/core.js'
const layer = {
  id: 'card',
  at: 20,
  from: 10,
  frames: 40,
  track: 'v2',
  opacity: 0.65,
  asset: '8e738357-d291-474e-8307-507a8dd80a9d',
  revision: 2,
  follow: true,
}
const s = {
  published: { layers: [layer] },
  edit: {
    frames: 200,
    spans: [
      { id: 'a', from: 30, to: 130, at: 0 },
      { id: 'b', from: 180, to: 280, at: 100 },
    ],
  },
}
const p = {
  id: 'sample',
  revision: 4,
  version: 4,
  rate: '25/1',
  studio: true,
  frames: 200,
  assets: [{ id: layer.asset, kind: 'video', frames: 90 }],
  tracks: [{ id: 'v1' }, { id: 'v2' }],
  clips: [
    layer,
    { id: 'a', at: 0, frames: 100, track: 'v1', from: 30 },
    { id: 'b', at: 100, frames: 100, track: 'v1', from: 180 },
  ],
}
const run = (id, op) => manualOptions(s, selection(p, { [id]: null }), op)
test('移动、吸附、裁剪约束在当前素材和成片范围内', () => {
  assert.deepEqual(dragFrames(p, layer, 'left', -20, 70), { at: 10, from: 0, frames: 50 })
  assert.equal(dragFrames(p, layer, 'right', 100, 70).frames, 80)
  assert.equal(dragFrames(p, layer, '', 9, 70, 2).at, 30)
  assert.equal(dragFrames(p, layer, '', 200, 70).at, 160)
  assert.deepEqual(run('card', { type: 'move', at: 78 }).layers, [{ ...layer, at: 78 }])
  assert.deepEqual(run('card', { type: 'trim', from: 12, frames: 38 }).layers, [
    { ...layer, at: 22, from: 12, frames: 38 },
  ])
  assert.deepEqual(run('card', { type: 'remove' }).layers, [])
})
test('分割两边沿用素材版本、透明度和连续的入点，禁止越界和误删框选片段', () => {
  const [a, b] = run('card', { type: 'split', at: 38 }).layers
  assert.deepEqual(a, { ...layer, frames: 18 })
  assert.deepEqual(b, { ...layer, at: 38, frames: 22, from: 28, id: b.id })
  assert.notEqual(a.id, b.id)
  assert.throws(() => run('card', { type: 'split', at: 60 }))
  assert.throws(() => manualOptions(s, selection(p, { card: [30, 32] }), { type: 'remove' }))
  assert.deepEqual(s.published.layers, [layer])
})
test('主轨裁剪、分割和换序保留关联素材的源帧，删除时同步移除跟随层', () => {
  assert.equal(run('a', { type: 'trim', from: 38, frames: 92 }).layers[0].at, 12)
  assert.equal(run('a', { type: 'move', at: 190 }).layers[0].at, 120)
  assert.deepEqual(run('a', { type: 'remove' }).layers, [])
  const { primary, layers } = run('a', { type: 'split', at: 15 })
  assert.equal(primary.length, 3)
  assert.equal(primary[1].from, 45)
  assert.equal(layers[0].at, 20)
})
test('每个手动操作和整次 AI 提交各占一步，连续撤销与重做，新分支清空重做', () => {
  let last = null,
    v = 1
  const step = (op) => (last = historyStep(last, op, ++v))
  step()
  step()
  step()
  assert.equal(step('undo').step, 4)
  assert.equal(step('undo').step, 3)
  assert.equal(step('undo').step, 2)
  assert.throws(() => step('undo'))
  assert.equal(step('redo').step, 2)
  assert.equal(step('redo').step, 3)
  assert.equal(step('redo').step, 4)
  step('undo')
  step()
  assert.deepEqual(last.future, [])
  assert.throws(() => step('redo'))
})
test('编辑副本按播放头分割，保留源帧与图层属性', () => {
  const q = change({ ...p, studio: false }, [{ action: 'split', id: 'card', at: 35 }], () => 'right')
  assert.deepEqual(q.clips.at(-1), { ...layer, id: 'right', at: 35, frames: 25, from: 25 })
  assert.equal(q.clips[0].frames, 15)
})
test('拖动时以片段首尾吸附播放头、主轨切点和相邻边界，可用零容差关闭', () => {
  const snap = dragPlan(p, layer, { delta: 9, playhead: 70, tolerance: 2 })
  assert.equal(snap.guide, 70)
  assert.equal(snap.values.at, 30)
  assert.deepEqual(gesture.parse(snap.gesture), { type: 'move', at: 30 })
  assert.equal(dragPlan(p, layer, { delta: 9, playhead: 70, tolerance: 0 }).values.at, 29)
  const cut = dragPlan(p, layer, { delta: 41, tolerance: 2 })
  assert.equal(cut.guide, 100)
  assert.equal(cut.values.at, 60)
  const q = { ...p, clips: [...p.clips, { ...layer, id: 'peer', at: 75 }] }
  assert.equal(dragPlan(q, layer, { delta: 16, tolerance: 2 }).guide, 75)
  assert.equal(dragPlan(q, layer, { delta: 18, edge: 'right' }).values.frames, 55)
  assert.match(dragPlan(q, layer, { delta: 28 }).error, /重叠/)
})
test('换轨保留来源、版本与效果，拒绝音画混用和同轨冲突', () => {
  const staged = dragPlan(p, layer, { delta: 3, track: 'v3' })
  assert.ok(!staged.error)
  const op = gesture.parse(staged.gesture)
  assert.deepEqual(run('card', op).layers, [{ ...layer, track: 'v3', at: 23 }])
  assert.match(dragPlan(p, layer, { delta: 3, track: 'a2' }).error, /同类型/)
  assert.throws(() => run('card', { ...op, track: 'a2' }), /同类型/)
  assert.throws(() => run('a', op), /同类型/)
  const peer = { ...layer, id: 'other', track: 'v3', at: 44 }
  const other = { ...s, published: { layers: [layer, peer] } }
  assert.throws(() => manualOptions(other, selection(p, { card: null }), op), /重叠/)
  assert.deepEqual(other.published.layers, [layer, peer])
  assert.deepEqual(s.published.layers, [layer])
})
test('拖主轨时磁吸换序与提交结果一致，向两端反拖恢复被裁帧', () => {
  const [, a, b] = p.clips
  const right = dragPlan(p, a, { pointer: 185, delta: 175 })
  assert.equal(right.guide, 100)
  assert.equal(right.shifts.get('b'), -100)
  assert.deepEqual(
    run('a', right.gesture).primary.map((q) => q.id),
    ['b', 'a']
  )
  const left = dragPlan(p, b, { pointer: 15, delta: -165 })
  assert.equal(left.guide, 0)
  assert.equal(left.shifts.get('a'), 100)
  assert.deepEqual(
    run('b', left.gesture).primary.map((q) => q.id),
    ['b', 'a']
  )
  assert.equal(dragPlan(p, a, { pointer: 140, delta: 80 }).values.at, 0)
  const trim = dragPlan(p, a, { delta: -50, edge: 'left' })
  assert.deepEqual(gesture.parse(trim.gesture), { type: 'trim', from: 0, frames: 130 })
  assert.deepEqual(run('a', trim.gesture).primary[0], { id: 'a', from: 0, to: 130 })
})
test('字幕移动、左右裁剪、分割和删除按原始口播帧写入，保留文字及位置', () => {
  // This caption starts 20 frames into a shot whose source in-point is 30.
  const analysis = { meta: { fps: 25 }, cues: [{ id: 1, start: 2, end: 3.2, text: '原始内容' }] }
  const published = { ...s.published, captionPosition: { x: 0.43, y: 0.7 }, edits: { 1: '手动改字' } }
  const captions = captionsFor(analysis, s.edit.spans, published)
  const state = { published, edit: { ...s.edit, rate: p.rate, captions } }
  const c = {
    id: 'caption-0',
    name: '字幕 1',
    type: 'caption',
    track: 'sub',
    at: 20,
    frames: 30,
    from: 0,
    metadata: { index: 0, cue: 1 },
  }
  const q = { ...p, clips: [...p.clips, c], tracks: [...p.tracks, { id: 'sub' }] }
  const selected = selection(q, { [c.id]: null })
  const edit = (op) =>
    captionsFor(analysis, state.edit.spans, manualOptions(state, selected, gesture.parse(op)))
  const drag = (edge, delta) => edit(dragPlan(q, c, { edge, delta }).gesture)
  const moved = drag('', 20)
  assert.equal(moved[0].start, 1.6)
  assert.equal(moved[0].end, 2.8)
  assert.equal(moved[0].text, '手动改字')
  assert.equal(moved[0].x, 0.43)
  assert.equal(moved[0].y, 0.7)
  assert.equal(drag('left', -8)[0].start, 0.48)
  assert.equal(drag('right', -5)[0].end, 1.8)
  assert.deepEqual(
    edit({ type: 'split', at: 33 }).map((c) => [c.start, c.end]),
    [
      [0.8, 1.32],
      [1.32, 2],
    ]
  )
  assert.throws(() => edit({ type: 'split', at: 50 }), /播放头/)
  assert.deepEqual(edit({ type: 'remove' }), [])
  assert.throws(() => edit({ type: 'move', at: 191 }), /超出/)
  assert.throws(() => edit({ type: 'trim', from: 5, frames: 20 }), /起止/)
  assert.throws(() => edit({ type: 'move', track: 'v2', at: 12 }), /同类型/)
  selected.items[0].metadata = { index: 0, cue: 77 }
  assert.throws(() => edit({ type: 'remove' }), /字幕已变化/)
  assert.equal(state.published.subtitleEdits, undefined)
})
test('副本只能移至同类型、可用且不冲突的轨道', () => {
  const q = {
    ...p,
    studio: false,
    tracks: [
      { id: 'v1', type: 'video' },
      { id: 'v2', type: 'motion' },
      { id: 'v3', type: 'motion' },
    ],
  }
  const move = { action: 'move', id: 'card', at: 75, track: 'v3' }
  assert.equal(change(q, [move]).clips[0].track, 'v3')
  assert.throws(() => change(q, [{ ...move, track: 'v1' }]), /轨道/)
  q.tracks[2].locked = true
  assert.throws(() => change(q, [move]), /轨道/)
  assert.match(dragPlan(q, layer, { track: 'v3', delta: 7 }).error, /锁定/)
  assert.equal(q.clips[0].track, 'v2')
})
test('字幕改动与主轨操作组合后只跟随所属镜头，删除不会错误转移到别的镜头', () => {
  const captionPatch = { from: 50, to: 80, parts: [{ start: 53, end: 78, text: '剪过的字幕', x: 0.42 }] }
  const published = { ...s.published, subtitleEdits: { 'a@1': captionPatch } }
  const edit = (op) => manualOptions({ ...s, published }, selection(p, { a: null }), op)
  const split = edit({ type: 'split', at: 35 })
  const key = split.primary[1].id + '@1'
  assert.deepEqual(split.subtitleEdits[key], captionPatch)
  assert.deepEqual(split.subtitleEdits['a@1'], captionPatch)
  const reordered = edit({ type: 'move', at: 175 })
  assert.deepEqual(reordered.subtitleEdits, published.subtitleEdits)
  const removed = edit({ type: 'remove' })
  assert.equal(removed.subtitleEdits?.['a@1'], undefined)
  assert.deepEqual(published.subtitleEdits, { 'a@1': captionPatch })
})
