import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { plan } from '../lib/edit.js'
import { editSchema } from '../lib/options.js'
import { encode, inspect } from '../lib/media.js'
import { render } from '../lib/render.js'
import { editSubtitle, retimeSubtitles } from '../public/changes.js'
import { titleState } from '../public/graphics.js'

function fixture() {
  const analysis = {
    meta: { duration: 6, fps: 25, rate: '25/1', width: 320, height: 180 },
    audio: { quiet: [], wave: [] },
    cues: [
      { id: 1, start: 0.2, end: 1.4, text: 'First' },
      { id: 2, start: 3, end: 4, text: 'Second' },
    ],
    retakes: [],
    thumbs: [{ index: 0, time: 0 }],
  }
  const options = {
    style: 'captions',
    primary: [
      { id: 'left', from: 0, to: 60 },
      { id: 'right', from: 60, to: 150 },
    ],
  }
  const run = () => plan(analysis, editSchema.parse(options))
  const change = (index, values) => {
    editSubtitle(options, run(), index, values)
    return run()
  }
  return { analysis, options, run, change }
}
test('全片字幕位置同步、覆盖、重置均不改其他文字或时间', () => {
  const { run, change } = fixture()
  const before = run()
  const first = change(0, { text: 'Edit', x: 0.3, y: 0.35 })
  assert.deepEqual(first.captions[1], before.captions[1])
  assert.equal(first.captions[0].x, 0.3)
  const all = change(1, { all: true, x: 0.4, y: 0.6 })
  assert.deepEqual(
    all.captions.map((c) => [c.x, c.y, c.text]),
    [
      [0.4, 0.6, 'Edit'],
      [0.4, 0.6, 'Second'],
    ]
  )
  const reset = change(0, { reset: true })
  assert.equal(reset.captions[0].x, undefined)
  assert.equal(reset.captions[1].y, 0.6)
  const undone = change(1, { reset: true, all: true })
  for (const [i, c] of undone.captions.entries()) {
    assert.equal(c.x, undefined)
    assert.equal(c.y, undefined)
    assert.equal(c.start, before.captions[i].start)
    assert.equal(c.end, before.captions[i].end)
  }
  assert.throws(() => change(1, { x: 1.1 }))
})
test('拆分、拖动、裁剪、删除及主轨重排后仍定位到正确的字幕片段', () => {
  const { options, run, change } = fixture()
  const split = change(0, { split: 17 })
  assert.deepEqual(
    split.captions.map((c) => [c.start, c.end]),
    [
      [0.2, 0.68],
      [0.68, 1.4],
      [3, 4],
    ]
  )
  change(1, { text: 'New', x: 0.35, y: 0.5 })
  const moved = change(1, { at: 20, frames: 14 })
  assert.equal(moved.captions[0].text, 'First')
  assert.equal(titleState(moved, 17 / 25).cue, null)
  assert.equal(titleState(moved, 20 / 25).cue.text, 'New')
  assert.equal(titleState(moved, 34 / 25).cue, null)
  change(0, { remove: true })
  options.primary.reverse()
  assert.deepEqual(
    run().captions.map((c) => [c.text, Math.round(c.start * 25), Math.round(c.end * 25)]),
    [
      ['Second', 15, 40],
      ['New', 110, 124],
    ]
  )
  assert.equal(run().captions[1].y, 0.5)
  assert.throws(() => change(1, { at: 22 }), /重叠/)
})
test('重复素材按实例编辑，图文、镜头与声音不随字幕拆分移动', () => {
  const { options, run, change } = fixture()
  options.primary[1] = { id: 'repeat', from: 0, to: 60 }
  const repeated = change(1, { text: 'Different', x: 0.3 })
  assert.deepEqual(
    repeated.captions.map((c) => [c.text, c.x]),
    [
      ['First', undefined],
      ['Different', 0.3],
    ]
  )
  options.primary[1] = { id: 'right', from: 60, to: 150 }
  options.style = 'studio'
  options.art = [{ cue: 1, kind: 'label', title: 'Title' }]
  const before = run()
  assert.ok(before.storyboard.scenes.length)
  assert.deepEqual(change(0, { text: 'Different text' }).storyboard, before.storyboard)
  change(0, { split: 13 })
  change(1, { at: 18, frames: 10 })
  const after = change(0, { remove: true })
  assert.deepEqual(after.storyboard, before.storyboard)
})
test('主轨切开后两侧继承字幕的位置，此后可独立编辑与删除', () => {
  const { options, run, change } = fixture()
  const before = change(0, { x: 0.3, y: 0.45 })
  const next = [{ id: 'left', from: 0, to: 20 }, { id: 'new', from: 20, to: 60 }, options.primary[1]]
  retimeSubtitles(options, before, next)
  options.primary = next
  assert.deepEqual(
    run().captions.map((c) => c.x),
    [0.3, 0.3, undefined]
  )
  const after = change(0, { x: 0.7, text: 'New' })
  assert.deepEqual(
    after.captions.map((c) => [c.x, c.text]),
    [
      [0.7, 'New'],
      [0.3, 'First'],
      [undefined, 'Second'],
    ]
  )
  retimeSubtitles(options, after, next.slice(1))
  options.primary = next.slice(1)
  const moved = change(0, { text: 'Later' })
  assert.deepEqual(
    moved.captions.map((c) => [c.x, c.text]),
    [
      [0.3, 'Later'],
      [undefined, 'Second'],
    ]
  )
})
test('非整数帧率下分割后的首帧包含、尾帧排除', () => {
  const { analysis, change } = fixture()
  Object.assign(analysis.meta, { fps: 30000 / 1001, rate: '30000/1001' })
  const edit = change(0, { at: 20, frames: 7 })
  assert.equal(titleState(edit, 20 / analysis.meta.fps).cue.text, 'First')
  assert.equal(titleState(edit, 27 / analysis.meta.fps).cue, null)
})
test('FFmpeg 成片中的字幕像素按归一化位置移动，未选中的字幕保持原位', async () => {
  const { analysis, change } = fixture()
  const dir = await mkdtemp(join(tmpdir(), 'cocut-sub-'))
  try {
    const video = join(dir, 'in.mp4')
    await encode([
      '-f',
      'lavfi',
      '-i',
      'color=black:s=320x180:r=25:d=6',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      video,
    ])
    analysis.meta = await inspect(video)
    const edit = change(0, { x: 0.3, y: 0.4 })
    await render(video, analysis, edit, dir, () => {}, new AbortController().signal, { burn: true })
    for (const [at, x, y] of [
      [0.8, 96, 72],
      [3.6, 160, 152],
    ]) {
      const data = []
      await encode(
        [
          '-ss',
          at,
          '-i',
          join(dir, 'cut.mp4'),
          '-frames:v',
          '1',
          '-f',
          'rawvideo',
          '-pix_fmt',
          'gray',
          'pipe:1',
        ],
        { data: (b) => data.push(b) }
      )
      let sx = 0,
        sy = 0,
        n = 0
      for (const [i, value] of Buffer.concat(data).entries())
        if (value > 80) {
          sx += i % 320
          sy += Math.floor(i / 320)
          n++
        }
      assert.ok(
        n > 10 && Math.abs(sx / n - x) < 5 && Math.abs(sy / n - y) < 5,
        JSON.stringify({ x, y, n, cx: sx / n, cy: sy / n })
      )
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
