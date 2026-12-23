import test from 'node:test'
import assert from 'node:assert/strict'
import { change, placementPlan, selection } from '../web/core.js'

const main = { id: 'main', kind: 'video', type: 'video', audio: true, frames: 800 }
const fx = { id: 'fade', kind: 'video', type: 'motion', frames: 63 }
const audio = { id: 'music', kind: 'audio', type: 'audio', frames: 80 }
const image = { id: 'card', kind: 'image', type: 'image' }
const p = {
  id: 'doc',
  revision: 2,
  studio: true,
  frames: 300,
  rate: '25/1',
  tracks: [
    { id: 'v1', type: 'video' },
    { id: 'v2', type: 'motion' },
    { id: 'a2', type: 'audio', locked: true },
  ],
  assets: [main, fx, audio, image],
  clips: [
    { id: 'c0', asset: 'main', track: 'v1', from: 0, at: 0, frames: 100 },
    { id: 'c1', asset: 'main', track: 'v1', at: 100, from: 120, frames: 200 },
    { id: 'm', asset: 'fade', track: 'v2', at: 200, from: 0, frames: 30 },
  ],
}
const plan = (m, track, pointer, range, tolerance = 0) =>
  placementPlan(p, m, range, { track, pointer, tolerance, playhead: 152 })

test('主轨插入不改变源选区，落点按帧吸附，允许片尾追加和整段插入', () => {
  const marked = { from: 71, frames: 50 }
  const snapped = plan(main, 'v1', 98.1, marked, 3)
  assert.equal(snapped.guide, 100)
  assert.deepEqual(snapped.gesture, {
    type: 'insert',
    track: 'v1',
    asset: 'main',
    at: 100,
    from: 71,
    frames: 50,
  })
  assert.equal(plan(main, 'v1', 98.1, marked).gesture.at, 98)
  assert.equal(plan(main, 'v1', 155, marked, 3).gesture.at, 152)
  const end = plan(main, 'v1', 300)
  assert.equal(end.error, undefined)
  assert.equal(end.gesture.frames, 800)
})
test('叠加轨优先让选段落入空位，超界不截短，不覆盖同轨片段', () => {
  const range = { from: 5, frames: 20 }
  const r = plan(fx, 'v2', 182, range, 3)
  assert.equal(r.gesture.at, 180)
  assert.equal(r.guide, 200)
  assert.match(plan(fx, 'v2', 183, range).error, /同轨/)
  assert.match(plan(fx, 'v3', 290, range).error, /片尾/)
  assert.equal(plan(fx, 'v3', 260, range).gesture.frames, 20)
  assert.equal(plan(fx, 'v3', 299, { from: 62, frames: 1 }).error, undefined)
  assert.ok(plan(fx, 'v3', 180, { from: 62, frames: 2 }).error)
  assert.ok(plan(fx, 'v1', 28).error)
  assert.equal(plan(image, 'v2', 25).gesture.frames, 75)
})
test('音轨仅接收有声素材并遵守轨道锁定', () => {
  assert.ok(plan(audio, 'v1', 10).error)
  assert.ok(plan(audio, 'v2', 10).error)
  assert.ok(plan(audio, 'a2', 10).error)
  assert.ok(plan(fx, 'a3', 10).error)
  assert.equal(plan(main, 'a3', 54, { from: 200, frames: 5 }).error, undefined)
  assert.equal(plan(audio, 'a3', 85).gesture.frames, 80)
})
test('Lab 副本显式新增轨道并向 AI 引用准确源时间', () => {
  const lab = { ...p, studio: false }
  const range = { from: 30, frames: 21 }
  const { gesture } = placementPlan(lab, fx, range, { track: '', pointer: 36 })
  const { from, frames, asset, at } = gesture
  let n = 0
  const next = change(lab, [{ action: 'add', asset, at, frames, values: { from }, newTrack: true }], () =>
    String(n++)
  )
  assert.equal(next.tracks.length, p.tracks.length + 1)
  const c = next.clips.at(-1)
  assert.equal(c.track, next.tracks[0].id)
  const [item] = selection(next, { [c.id]: null }).items
  assert.deepEqual(
    [item.timeline.start, item.timeline.endExclusive, item.source.start, item.source.endExclusive],
    [36, 57, 30, 51]
  )
})
