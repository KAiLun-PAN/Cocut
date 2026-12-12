import test from 'node:test'
import assert from 'node:assert/strict'
import { createCanvas } from '@napi-rs/canvas'
import { align } from '../lib/speech.js'
import { plan } from '../lib/edit.js'
import { displaySize } from '../lib/media.js'
import { overlayFrames } from '../lib/finish.js'
import { merge, validate } from '../lib/team.js'
import { editSchema } from '../lib/options.js'
import { titleState, drawTitles } from '../public/graphics.js'
import { storyboard, splitTitle, layoutKinds } from '../public/storyboard.js'
import { combineDraft } from '../public/changes.js'
import { scoreBytes, bedOptions } from '../public/soundtrack.js'
import { score } from '../lib/score.js'
import { sequence, assemble } from '../public/sequence.js'

const cue = (id, start, end, text) => ({ id, start, end, text })
function recording() {
  return {
    meta: { duration: 20, fps: 30, rate: '30/1', width: 540, height: 960, audio: 'aac' },
    audio: {
      wave: [],
      quiet: [
        { start: 0, end: 1.6 },
        { start: 4, end: 4.88 },
        { start: 8.1, end: 8.98 },
        { start: 17.43, end: 20 },
      ],
    },
    retakes: [],
    thumbs: [{ time: 0, index: 0, light: 117, contrast: 66, change: 0 }],
    cues: [
      cue(1, 1.62, 4, '我们花了7天'),
      cue(2, 4.88, 6, '一路向北'),
      cue(3, 6.15, 8.1, '雾在这时散了'),
      cue(4, 8.98, 9.56, '第二'),
      cue(5, 9.61, 11.35, '等日出'),
      cue(6, 11.7, 13.2, '看第一缕光'),
      cue(7, 13.67, 15.31, '走进山谷'),
      cue(8, 15.66, 17.42, '光从哪里来？'),
    ],
  }
}
test('reviewed lines follow word timing, preserve digits and retain review IDs across takes', () => {
  const talk = [
    {
      ...cue(1, 0.35, 3.7, '我们听见风声然后看见海面'),
      words: [
        { text: '我们听见风声', start: 0.35, end: 1.6 },
        { text: '然后看见海面', start: 2.3, end: 3.7 },
      ],
    },
  ]
  const result = align(talk, '我们听见风声\n然后看见海面。', [], true)
  assert.deepEqual(result.lines, [cue(1, 0.35, 1.6, '我们听见风声'), cue(2, 2.3, 3.7, '然后看见海面。')])
  assert.deepEqual(result.uncertain, [])
  for (const text of ['最后走了19公里', '最后走了1.8公里', '最后走了1，8公里']) {
    const a = align([cue(1, 0, 2, '最后走了18公里')], text, [], true)
    assert.ok(!a.lines)
  }
  const different = align(talk, '没有一句相关的内容', [], true)
  assert.ok(!different.lines && different.reason)
  const retry = [
    cue(1, 0.35, 1.5, '等到这片山林亮起来'),
    cue(2, 2, 3.5, '等到这片山林亮起来'),
    cue(3, 4, 5, '我们才可以出法'),
  ]
  const guided = align(retry, '等到这片山林亮起来\n我们才可以出发', [{ cue: 1 }], true)
  assert.deepEqual(guided.uncertain, [3])
  assert.equal(guided.lines[0].id, 1)
  assert.equal(guided.lines.find((x) => x.id === guided.uncertain[0]).text, '我们才可以出发')
})
test('spoken pacing retains more air before chapters and preserves protected edges', () => {
  const a = recording()
  const ed = plan(a, { pace: 'spoken', trim: true })
  assert.equal(ed.spans[0].from, 39)
  assert.equal(ed.spans.at(-1).to, 535)
  const gaps = ed.proposals.filter((p) => p.type === 'pause')
  assert.equal(gaps.length, 2)
  assert.ok(gaps[0].to - gaps[0].from > gaps[1].to - gaps[1].from)
  assert.equal(ed.captions.length, 8)
  const safe = plan(a, { pace: 'spoken', trim: true, protect: [{ start: 0.3, end: 1 }] })
  assert.equal(safe.spans[0].from, 0)
  const restored = plan(a, {
    pace: 'spoken',
    trim: true,
    restore: [ed.proposals.find((p) => p.type === 'edge').id],
  })
  assert.equal(restored.spans[0].from, 0)
  assert.equal(plan(a).storyboard, undefined)
})
test('a multi-line direction follows exact caption onsets and respects picture coverage', () => {
  const a = recording()
  const opts = {
    mode: 'manual',
    style: 'studio',
    art: [{ cue: 5, kind: 'checklist', title: '行程', lines: ['日出', '第一缕光', '山谷'], hold: 3 }],
  }
  const ed = plan(a, opts)
  const m = ed.storyboard.scenes.find((x) => x.cue === 5)
  assert.deepEqual(m.timing, [0, 2.09, 4.06])
  assert.equal(titleState(ed, 14).scene.cue, 5)
  assert.ok(ed.storyboard.sounds.some((s) => s.type === 'key' && Math.abs(s.time - 13.755) < 0.001))
  assert.ok(ed.storyboard.shots.length)
  assert.equal(plan(a, { ...opts, camera: 'fixed' }).storyboard.shots.length, 0)
  assert.equal(
    plan({ ...a, meta: { ...a.meta, height: 480, width: 720 } }, opts).storyboard.shots.length,
    0
  )
  const layers = [{ track: 'v2', asset: 'source', id: 'v', from: 0, at: 0, frames: 600 }]
  const covered = plan(a, { mode: 'manual', style: 'studio', layers })
  assert.equal(covered.storyboard.shots.length, 0)
  assert.equal(covered.storyboard.scenes.length, 0)
  assert.equal(
    plan(a, { mode: 'manual', style: 'studio', layers: [{ ...layers[0], track: 'a2' }] }).storyboard.music,
    'off'
  )
  const compiled = assemble(sequence(ed, a))
  assert.deepEqual(compiled.storyboard, ed.storyboard)
})
test('a repeated clip repeats its art while removing a cue removes its scene', () => {
  const a = recording(),
    opts = {
      style: 'studio',
      art: [{ cue: 1, kind: 'metric', title: '7天' }],
      sfx: false,
      music: 'off',
      primary: [
        { from: 0, to: 125, id: 'x' },
        { from: 0, to: 125, id: 'copy' },
      ],
    }
  const e = plan(a, opts)
  assert.deepEqual(
    e.storyboard.scenes.map((m) => m.cue),
    [1, 1]
  )
  assert.equal(e.storyboard.sounds.length, 0)
  assert.equal(plan(a, { ...opts, edits: { 1: '' } }).storyboard.scenes.length, 0)
  assert.throws(() => plan(a, { ...opts, art: [...opts.art, ...opts.art] }), /一种动效/)
  assert.throws(() => plan(a, { ...opts, art: [{ ...opts.art[0], highlight: 'not present' }] }), /强调词/)
})
test('every layout paints both orientations and the encoder streams transparent empty frames', () => {
  for (const kind of layoutKinds.filter((k) => k !== 'speaker')) {
    const edit = {
      duration: 5,
      frames: 150,
      rate: '30/1',
      spans: [],
      captions: [cue(1, 1, 3, '我们花了7天去看海。')],
    }
    edit.storyboard = storyboard(edit, {
      style: 'studio',
      art: [{ cue: 1, kind, title: kind === 'metric' ? '7天' : '第一', lines: ['A：看海', 'B：看山'] }],
    })
    for (const [w, h] of [
      [240, 426],
      [426, 240],
    ]) {
      const film = createCanvas(w, h)
      drawTitles(film.getContext('2d'), 1.8, w, h, edit)
      assert.ok(
        film.data().some((x) => x > 40),
        kind
      )
    }
  }
  const a = recording(),
    ed = plan(a, { style: 'captions' })
  const flow = overlayFrames(ed, a.meta, 120, 214)
  assert.ok(flow.next().value.every((x) => !x))
  for (let i = 0; i < 61; i++) flow.next()
  assert.ok(flow.next().value.some((x) => x !== 0))
  flow.return()
  assert.equal(splitTitle('早上好，世界。', 4, true).join(''), '早上好，世界。')
})
test('each graphic has an owner, explicit limits and cue-level merge conflicts', () => {
  const a = recording(),
    scene = { cue: 4, kind: 'quote', title: '回到山里' }
  const manual = { ...scene, kind: 'label' }
  assert.throws(() => editSchema.parse({ art: [{ ...scene, hold: 12 }] }))
  assert.throws(() => validate(a, { role: 'graphics', art: [{ ...scene, cue: 52 }] }))
  assert.throws(() => validate(a, { role: 'story', art: [scene] }))
  const edited = merge(a, {}, [{ role: 'graphics', art: [scene] }])
  assert.equal(edited.style, 'studio')
  const conflict = combineDraft({}, { art: [manual] }, edited)
  assert.deepEqual(conflict.conflicts, ['第 4 句动效'])
  assert.deepEqual(conflict.options.art, [manual])
})
test('audio synthesis shares sample-exact output and camera metadata follows display rotation', () => {
  const event = [{ time: 0.09, type: 'key' }],
    config = bedOptions('scenic', true)
  assert.deepEqual(Buffer.from(scoreBytes(0.4, event, config)), score(0.4, event, config))
  const v = { width: 1920, height: 1080 }
  for (const info of [{ tags: { rotate: '270' } }, { side_data_list: [{ rotation: -90 }] }])
    assert.deepEqual(displaySize({ ...v, ...info }), { width: 1080, height: 1920 })
  assert.deepEqual(displaySize({ ...v, tags: { rotate: '180' } }), v)
})

test('a one-frame gap between full panels and cover clips never flashes the speaker', () => {
  const clip = { at: 0, frames: 90, track: 'v2', fit: 'cover' }
  const settings = {
    style: 'studio',
    art: [{ cue: 1, kind: 'checklist', title: '核对', lines: ['内容'], seconds: 2 }],
  }
  const make = (layers) => {
    const edit = {
      rate: '30/1',
      duration: 9,
      frames: 270,
      captions: [cue(1, 3.02, 4.95, '核对内容')],
      layers,
    }
    edit.storyboard = storyboard(edit, settings)
    return edit
  }
  const edit = make([clip, { ...clip, at: 151 }])
  const plain = make([])
  assert.equal(edit.storyboard.scenes[0].start, 3.02)
  assert.deepEqual(edit.storyboard.sounds, plain.storyboard.sounds)
  assert.deepEqual(edit.captions, plain.captions)
  const alpha = (edit, t) => {
    const image = createCanvas(180, 320)
    drawTitles(image.getContext('2d'), t, 180, 320, edit)
    return image.data()[3]
  }
  for (const frame of [90, 91, 92, 149, 150]) assert.equal(alpha(edit, frame / 30), 255)
  for (const frame of [89, 151]) assert.equal(alpha(edit, frame / 30), 0)
  for (const props of [
    { frames: 88 },
    { opacity: 0.6 },
    { fit: 'pip' },
    { fit: 'contain' },
    { track: 'a3' },
  ])
    assert.equal(alpha(make([{ ...clip, ...props }]), 3), 0)
  const frames = [...overlayFrames(edit, { fps: 30 }, 64, 96)]
  assert.equal(frames[90][3], 255)
  // The title must already be readable, not an empty black frame.
  const hasInk = (frame) => frame.some((v, i) => i % 4 === 0 && v > 128)
  assert.ok(hasInk(frames[90]))
  assert.ok(hasInk(frames[150]))
  assert.equal(frames[150][3], 255)
  for (const [title, solid] of [
    ['7天', true],
    ['7days', true],
    ['7次', false],
  ]) {
    const metric = { ...edit }
    metric.storyboard = storyboard(metric, { ...settings, art: [{ cue: 1, kind: 'metric', title }] })
    assert.equal(alpha(metric, 3), solid ? 255 : 0)
  }
  const cards = { ...edit, layers: [], captions: [...edit.captions, cue(2, 5.035, 7, '第二张')] }
  cards.storyboard = storyboard(cards, { ...settings, art: [...settings.art, { cue: 2, kind: 'quote' }] })
  for (const f of [150, 151, 152]) assert.equal(alpha(cards, f / 30), 255)
})
