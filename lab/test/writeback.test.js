import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { scopedOptions, editInput, checkPlan } from '../writeback.js'
import { selection } from '../web/core.js'

function fixture() {
  const id = randomUUID(),
    asset = randomUUID()
  const layers = [
    { id: 'video', asset, track: 'v2', at: 10, from: 6, frames: 80, revision: 2 },
    { id: 'fx', asset, track: 'a3', at: 10, from: 1, frames: 80 },
  ]
  const p = {
    id,
    version: 3,
    revision: 3,
    rate: '30/1',
    studio: true,
    assets: [],
    tracks: ['v1', 'v2', 'a3', 'sub', 'title'].map((id) => ({ id, name: id })),
    clips: [
      { id: 's0', track: 'v1', at: 0, from: 10, frames: 100 },
      ...layers,
      { id: 'cap', at: 30, frames: 30, type: 'caption', track: 'sub', metadata: { cue: 3 } },
      { id: 'scene', at: 30, frames: 30, type: 'title', track: 'title', metadata: { cue: 3 } },
    ],
  }
  const s = {
    published: { layers, art: [{ cue: 3, kind: 'label', title: '标题' }] },
    edit: { spans: [{ from: 10, to: 110, at: 0 }], captions: [{ id: 3, text: '原文' }] },
  }
  return { p, s, run: (picks, edits) => scopedOptions(s, selection(p, picks), edits) }
}
test('Studio 跨轨局部修改仅改变选中时间，保留源入点、两端和素材版本', () => {
  const { s, run } = fixture()
  const before = structuredClone(s)
  const out = run({ video: [35, 58], fx: [38, 62], s0: [36, 50] }, [
    { id: 'video', values: { opacity: 0.6 } },
    { id: 'fx', values: { gain: 0.3 } },
    { id: 's0', values: { gain: 0.5 } },
  ])
  assert.deepEqual(s, before)
  assert.deepEqual(
    out.layers.map((c) => [c.at, c.from, c.frames, c.opacity ?? c.gain ?? 1]),
    [
      [10, 6, 25, 1],
      [35, 31, 23, 0.6],
      [58, 54, 32, 1],
      [10, 1, 28, 1],
      [38, 29, 24, 0.3],
      [62, 53, 28, 1],
    ]
  )
  assert.deepEqual(
    out.primary.map((c) => [c.from, c.to, c.gain ?? 1]),
    [
      [10, 46, 1],
      [46, 60, 0.5],
      [60, 110, 1],
    ]
  )
  assert.equal(out.layers[1].revision, 2)
  assert.equal(out.layers[1].id, 'video')
})
test('Studio 文本和图文精确对应字幕编号，不扩大半句选区', () => {
  const { run, s } = fixture()
  const edits = [
    { id: 'cap', values: { text: '新字幕' } },
    { id: 'scene', values: { text: '新标题' } },
  ]
  const out = run({ cap: null, scene: null }, edits)
  assert.equal(out.edits[3], '新字幕')
  assert.equal(out.art[0].title, '新标题')
  assert.throws(() => run({ cap: [34, 55], scene: null }, edits), /完整/)
  s.edit.captions.push({ id: 3, text: '重复' })
  assert.throws(() => run({ cap: null, scene: null }, edits), /多个位置/)
})
test('Studio 拒绝未选、重复、类型错误、部分移动、非法范围与不明属性', () => {
  const { run, p } = fixture()
  const picks = { video: [35, 58] }
  const valid = { id: 'video', values: { opacity: 0.4 } }
  for (const edits of [
    [{ id: 'fx', values: { gain: 0.5 } }],
    [valid, valid],
    [{ id: 'video', values: { gain: 1 } }],
    [{ id: 'video', values: { at: 12 } }],
  ])
    assert.throws(() => run(picks, edits))
  for (const values of [{ opacity: 1.1 }, { gain: -1 }, { path: '/tmp/x' }])
    assert.throws(() =>
      editInput.parse({
        project: p.id,
        version: 3,
        selectionId: randomUUID(),
        edits: [{ id: 'video', values }],
      })
    )
})

test('字幕位置可同步全片，AI 只改选中文字，校验拒绝旁句错位、改字或改时间', async () => {
  const { plan } = await import('../../lib/edit.js')
  const { p, s, run } = fixture()
  const analysis = {
    meta: { fps: 30, rate: '30/1', width: 640, height: 360, duration: 6 },
    cues: [
      { id: 3, start: 1, end: 2, text: '原句' },
      { id: 4, start: 2, end: 3, text: '后句' },
    ],
    retakes: [],
    audio: { quiet: [], wave: [] },
    thumbs: [{ index: 0, time: 0 }],
  }
  s.published = { style: 'captions', primary: [{ id: 'clip', from: 0, to: 180 }] }
  s.edit = plan(analysis, s.published)
  const picks = { cap: null }
  p.clips.find((c) => c.id === 'cap').metadata.index = 0
  const current = selection(p, picks)
  const edits = [{ id: 'cap', values: { text: '替换', x: 0.4, y: 0.6, all: true } }]
  const next = plan(analysis, run(picks, edits))
  assert.deepEqual(
    next.captions.map((c) => [c.text, c.x, c.y]),
    [
      ['替换', 0.4, 0.6],
      ['后句', 0.4, 0.6],
    ]
  )
  checkPlan(s, next, current, edits)
  assert.throws(() => checkPlan(s, next, current, [{ id: 'cap', values: { text: '替换' } }]), /其他字幕/)
  for (const override of [{ start: 2.2 }, { text: '误改' }]) {
    const invalid = structuredClone(next)
    Object.assign(invalid.captions[1], override)
    assert.throws(() => checkPlan(s, invalid, current, edits), /其他字幕/)
  }
  s.published = run(picks, edits)
  s.edit = next
  const local = [{ id: 'cap', values: { reset: true } }]
  const reset = plan(analysis, run(picks, local))
  checkPlan(s, reset, current, local)
  assert.equal(reset.captions[0].x, undefined)
  assert.equal(reset.captions[1].x, 0.4)
  assert.equal(reset.captions[0].text, '替换')
})
