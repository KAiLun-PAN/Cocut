import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, writeFile, readdir, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { plan } from '../../lib/edit.js'
import { encode } from '../../lib/media.js'
import { editSubtitle } from '../../public/changes.js'
import { gesture, manualOptions } from '../manual.js'
import { studio, studioFocus } from '../studio.js'
import { commitStudio, studioStatus, submitManual } from '../writeback.js'

function model() {
  const analysis = {
    meta: { width: 320, height: 180, frames: 150, fps: 25, rate: '25/1', duration: 6 },
    audio: { quiet: [], wave: [] },
    thumbs: [],
    retakes: [],
    cues: [
      { id: 1, text: '第一句', start: 0.2, end: 1.4 },
      { id: 2, text: '第二句', start: 3.2, end: 4 },
    ],
  }
  const media = randomUUID()
  const published = {
    mode: 'manual',
    style: 'captions',
    music: 'off',
    primary: [
      { id: 'a', from: 0, to: 70, gain: 0.48 },
      { id: 'b', from: 70, to: 115 },
    ],
    layers: [
      {
        id: 'overlay',
        asset: media,
        revision: 2,
        at: 9,
        from: 10,
        frames: 30,
        track: 'v2',
        follow: true,
        opacity: 0.6,
      },
      {
        id: 'late',
        asset: media,
        revision: 2,
        at: 81,
        from: 1,
        frames: 20,
        track: 'v3',
        follow: true,
        fit: 'pip',
        x: 0.8,
      },
    ],
  }
  const p = {
    tracks: [],
    assets: [
      { id: 'main', kind: 'video', frames: 150 },
      {
        id: media + '-v2',
        kind: 'video',
        type: 'motion',
        studioId: media,
        frames: 75,
        revision: 2,
        audio: true,
      },
      ...['image', 'audio'].map((kind) => ({
        id: kind,
        studioId: randomUUID(),
        revision: 1,
        kind,
        frames: kind === 'image' ? 0 : 100,
      })),
    ],
  }
  editSubtitle(published, plan(analysis, published), 0, { text: '手动改字', x: 0.24, y: 0.6 })
  return { analysis, p, published, edit: plan(analysis, published), media }
}
const op = { type: 'insert', asset: 'main', track: 'v1', at: 20, from: 125, frames: 10 }
const insert = (s, fields) => manualOptions(s, null, gesture.parse({ ...op, ...fields }), 'new')

test('原片插进镜头中途，保留原音量、图层取样、字幕改字与位置；同源重复不继承单次位置', () => {
  const s = model()
  const opts = insert(s)
  const edit = plan(s.analysis, opts)
  assert.equal(edit.frames, 125)
  assert.deepEqual(
    edit.spans.map((r) => [r.at, r.from, r.to, r.gain]),
    [
      [0, 0, 20, 0.48],
      [20, 125, 135, undefined],
      [30, 20, 70, 0.48],
      [80, 70, 115, undefined],
    ]
  )
  assert.equal(edit.spans[1].id, 'new')
  assert.deepEqual(
    edit.layers.map((c) => [c.at, c.from, c.frames, c.opacity, c.x]),
    [
      [9, 10, 11, 0.6, undefined],
      [30, 21, 19, 0.6, undefined],
      [91, 1, 20, undefined, 0.8],
    ]
  )
  assert.deepEqual(
    edit.captions.map((c) => [c.text, c.start, c.end, c.x, c.y]),
    [
      ['手动改字', 0.2, 0.8, 0.24, 0.6],
      ['手动改字', 1.2, 1.8, 0.24, 0.6],
      ['第二句', 3.6, 4.4, undefined, undefined],
    ]
  )
  const copy = plan(s.analysis, insert(s, { from: 20 }))
  assert.deepEqual(
    copy.captions.map((c) => c.x),
    [0.24, undefined, 0.24, undefined]
  )
  assert.equal(s.published.primary.length, 2)
  assert.equal(s.published.layers[0].frames, 30)
})

test('手调时间偏离原口播的字幕按画面实际位置拆开；片首、剪点与片尾不产生空片段', () => {
  const s = model()
  editSubtitle(s.published, s.edit, 0, { at: 50, frames: 14 })
  s.edit = plan(s.analysis, s.published)
  for (const [at, expected] of [
    [0, [[60, 74]]],
    [45, [[60, 74]]],
    [
      54,
      [
        [50, 54],
        [64, 74],
      ],
    ],
    [70, [[50, 64]]],
    [115, [[50, 64]]],
  ]) {
    const after = plan(s.analysis, insert(s, { at }))
    const lines = after.captions.filter((r) => r.id === 1)
    assert.deepEqual(
      lines.map((r) => [Math.round(r.start * 25), Math.round(r.end * 25)]),
      expected
    )
    assert.ok(lines.every((r) => r.text === '手动改字' && r.x === 0.24))
    assert.equal(after.spans.length, [0, 70, 115].includes(at) ? 3 : 4)
  }
})

test('拖放校验素材版本、轨道、音频、空位、选段范围及锁定状态，图片使用画面完整适配', () => {
  const s = model(),
    motion = s.p.assets[1].id
  const put = (asset, track, extra) => insert(s, { asset, track, at: 44, from: 0, ...extra }).layers.at(-1)
  assert.equal(put('image', 'v3').fit, 'contain')
  assert.equal(put(motion, 'v2').revision, 2)
  assert.equal(put('audio', 'a2').gain, 1)
  assert.equal(put(motion, 'a3').gain, 1)
  assert.throws(() => put('image', 'v1'), /主轨/)
  assert.throws(() => put('image', 'v2', { from: 2 }), /范围/)
  assert.throws(() => put('image', 'a3'), /音频/)
  assert.throws(() => put('audio', 'v2'), /音频/)
  assert.throws(() => put('main', 'a2'), /音频/)
  assert.throws(() => put(motion, 'v2', { at: 38 }), /重叠/)
  assert.throws(() => put(motion, 'v2', { at: 110 }), /范围/)
  assert.throws(() => put(motion, 'v2', { from: 70 }), /范围/)
  assert.throws(() => put(motion, 'v2', { frames: 0 }))
  assert.throws(() => put(motion, 'v2', { revision: 99 }))
  assert.throws(() => put('main', 'v1', { at: 116 }), /主轨/)
  assert.throws(() => put('main', 'v1', { from: 149 }), /范围/)
  assert.throws(() => put(s.media + '-v1', 'v2'), /版本/)
  s.p.tracks.push({ id: 'v2', locked: true })
  assert.throws(() => put(motion, 'v2'), /锁定/)
})

async function fixture(t, playable = false) {
  const tmp = await mkdtemp(join(tmpdir(), 'cocut-insert-'))
  const project = randomUUID(),
    dir = join(tmp, '.cocut', project)
  const env = { COCUT_STUDIO_CACHE: join(tmp, 'cache'), COCUT_STUDIO_PROJECT: dir }
  const previous = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]))
  Object.assign(process.env, env)
  t.after(async () => {
    for (const [key, v] of Object.entries(previous)) {
      if (v == null) delete process.env[key]
      else process.env[key] = v
    }
    await rm(tmp, { recursive: true, force: true })
  })
  const { analysis, published, media } = model()
  const path = join(tmp, 'source.mp4'),
    layer = join(dir, 'media', media, 'v2.mp4')
  await mkdir(join(dir, 'v1'), { recursive: true })
  await mkdir(join(dir, 'media', media), { recursive: true })
  const json = (file, data) => writeFile(join(dir, file), JSON.stringify(data))
  if (playable) {
    await encode([
      '-f',
      'lavfi',
      '-i',
      'color=c=green:s=320x180:r=25:d=6',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=330:duration=6',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      path,
    ])
    analysis.meta.audio = 'aac'
    published.music = 'talk'
  } else await writeFile(path, 'source')
  const edit = plan(analysis, published)
  await writeFile(layer, 'overlay')
  await writeFile(join(dir, 'v1', 'cut.mp4'), 'render')
  await json('analysis.json', analysis)
  await json('library.json', {
    items: [
      {
        id: media,
        name: '旧素材',
        revision: 3,
        kind: 'video',
        duration: 1,
        revisions: [{ revision: 2, path: layer, kind: 'video', duration: 3, audio: true }],
      },
    ],
  })
  await json('v1/options.json', published)
  await json('v1/edit.json', edit)
  await json('v1/verification.json', { video: { ...analysis.meta, frames: edit.frames } })
  await json('project.json', { name: '测试', version: 1, path, size: (await stat(path)).size })
  return { project, dir, media }
}

test('无选区插入以当前版本落盘，叠加素材保持历史版本，AI 读取人工结果，能逐步撤销重做', async (t) => {
  const { project, dir, media } = await fixture(t)
  const primary = await submitManual({ project, version: 1, gesture: op })
  assert.equal(primary.status, 'ready')
  assert.equal(primary.changed[0], primary.inserted)
  assert.equal(primary.version, 2)
  const activity = await studioStatus(project)
  assert.equal(activity.targets[0].pickup, 'main')
  assert.equal(activity.targets[0].clip, primary.inserted)
  assert.deepEqual((await readdir(join(dir, 'v2'))).sort(), ['change.json', 'edit.json', 'options.json'])
  const put = { ...op, asset: media + '-v2', track: 'v3', from: 5, at: 43 }
  await assert.rejects(submitManual({ project, version: 1, gesture: put }), /版本/)
  await assert.rejects(
    submitManual({ project, version: 2, gesture: { ...put, asset: media + '-v1' } }),
    /版本/
  )
  const next = await submitManual({ project, version: 2, gesture: put })
  const { p } = await studio()
  const layer = p.clips.find((c) => c.id === next.inserted)
  assert.deepEqual(
    [layer.at, layer.from, layer.frames, layer.asset, layer.fit],
    [43, 5, 10, media + '-v2', 'contain']
  )
  const selected = await studioFocus({ project, revision: 3, picks: { [layer.id]: null } })
  await commitStudio({
    project,
    version: 3,
    selectionId: selected.selectionId,
    edits: [{ id: layer.id, values: { opacity: 0.45 } }],
  })
  assert.equal((await studio()).p.clips.find((c) => c.id === layer.id).opacity, 0.45)
  const undo = await commitStudio({ project, version: 4 }, 'undo')
  assert.equal(undo.author, 'ai')
  assert.equal((await studio()).p.clips.find((c) => c.id === layer.id).opacity, undefined)
  const undoInsert = await commitStudio({ project, version: 5 }, 'undo')
  assert.equal(undoInsert.author, 'user')
  assert.equal(
    (await studio()).p.clips.some((c) => c.id === layer.id),
    false
  )
  await commitStudio({ project, version: 6 }, 'redo')
  assert.equal((await studio()).p.clips.find((c) => c.id === layer.id).at, 43)
})

test('原片和配乐仅在首次放到副轨时入库，原声与画中画复用同一真实素材版本', async (t) => {
  const { project, dir } = await fixture(t, true)
  const add = (version, asset, track, at) =>
    submitManual({ project, version, gesture: { ...op, asset, track, at, from: 3, frames: 18 } })
  await assert.rejects(add(1, 'main', 'v2', 10), /重叠/)
  assert.equal((await readdir(join(dir, 'media'))).length, 1)
  const audio = await add(1, 'main', 'a2', 10)
  const pip = await add(2, 'main', 'v3', 30)
  const music = await add(3, 'score', 'a3', 12)
  const { p, library } = await studio()
  assert.equal(library.items.length, 3)
  const clip = (result) => p.clips.find((c) => c.id === result.inserted)
  assert.equal(clip(audio).asset, clip(pip).asset)
  assert.equal(clip(audio).gain, 1)
  assert.equal(clip(pip).fit, 'pip')
  assert.equal(clip(music).gain, 1)
  assert.equal(clip(music).from, 3)
  assert.notEqual(clip(music).asset, 'score')
  assert.equal(p.version, 4)
})

test('缓存仍显示但源文件已离线时，不会把失效素材插入下一版本', async (t) => {
  const { project, dir, media } = await fixture(t)
  await studio()
  await rm(join(dir, 'media', media, 'v2.mp4'))
  const gesture = { ...op, asset: media + '-v2', track: 'v2', from: 0, at: 50 }
  await assert.rejects(submitManual({ project, version: 1, gesture }), /素材已离线/)
  await assert.rejects(stat(join(dir, 'v2')), { code: 'ENOENT' })
})
