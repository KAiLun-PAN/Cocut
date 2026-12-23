import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, realpath, readFile, readdir, stat, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { atomicJson, readJSON, Library } from '../../lib/library.js'
import { encode, inputFlags } from '../../lib/media.js'
import { layerGraph } from '../../lib/layers.js'
import { filters } from '../../lib/render.js'
import { resolveLayers } from '../../public/multitrack.js'
import { manualOptions } from '../manual.js'
import { prepareInsertAsset } from '../insert-asset.js'

async function fixture(t) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'cocut-insert-')))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const library = { items: [], selection: { asset: 'main' } }
  await atomicJson(join(dir, 'library.json'), library)
  const scoreFile = 'score-' + 'a'.repeat(64) + '.wav'
  const video = join(dir, 'original.mp4')
  const score = join(dir, 'score.wav')
  await encode([
    '-f',
    'lavfi',
    '-i',
    'color=c=blue:s=160x90:r=25:d=1',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=440:duration=1',
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    video,
  ])
  const p = {
    id: randomUUID(),
    rate: '25/1',
    tracks: [],
    assets: [
      { id: 'main', name: '真人口播', kind: 'video', file: 'original.mp4', frames: 25, audio: true },
      { id: 'score', name: '音乐', kind: 'audio', file: scoreFile, frames: 25 },
    ],
  }
  let generated
  const files = new Map([
    ['original.mp4', { src: video, kind: 'video' }],
    [
      scoreFile,
      {
        kind: 'audio',
        ensure: async () => {
          generated ??= encode(['-f', 'lavfi', '-i', 'sine=frequency=1000:duration=1', score])
          await generated
          return score
        },
      },
    ],
  ])
  return { dir, p, files, library, published: {}, edit: { frames: 25 } }
}
const operation = (asset, track) => ({ type: 'insert', asset, track, at: 0, from: 2, frames: 20 })

test('主片叠加、画中画和原声复用一个独立素材，生成配乐固定版本后可重新打开并合成', async (t) => {
  const s = await fixture(t)
  const src = s.files.get('original.mp4').src
  const before = await readFile(src)
  const input = operation('main', 'v2')
  const main = await prepareInsertAsset(s, input)
  assert.equal(input.asset, 'main')
  const mapped = s.p.assets.find((a) => a.id === main.asset)
  assert.equal(mapped.insertSource, 'main')
  assert.equal(mapped.kind, 'video')
  assert.equal(mapped.audio, true)
  assert.equal(mapped.frames, 25)
  assert.equal(mapped.id, mapped.studioId + '-v1')
  const bin = s.library.items[0]
  assert.notEqual((await stat(src)).ino, (await stat(bin.path)).ino)
  assert.deepEqual(await readFile(bin.path), before)
  assert.deepEqual(await readFile(src), before)
  assert.ok((await stat(bin.thumb)).size > 0)
  const options = []
  for (const track of ['v2', 'v3', 'a2', 'a3']) {
    const op = await prepareInsertAsset(s, operation('main', track))
    assert.equal(op.asset, main.asset)
    const layer = manualOptions(s, null, op).layers[0]
    assert.equal(layer.asset, mapped.studioId)
    if (track === 'v3') assert.equal(layer.fit, 'pip')
    if (track !== 'a3') options.push(layer)
  }
  assert.equal(s.library.items.length, 1)
  const sound = await prepareInsertAsset(s, operation('score', 'a3'))
  assert.equal(s.library.items.length, 2)
  assert.equal(s.library.items[1].insertSource, 'score')
  assert.deepEqual(s.library, await readJSON(join(s.dir, 'library.json')))
  assert.deepEqual(s.library.selection, { asset: 'main' })
  options.push(manualOptions(s, null, sound).layers[0])
  // The cache is disposable; published layers must survive without it.
  await unlink(join(s.dir, 'score.wav'))
  const reused = await prepareInsertAsset(s, operation('score', 'a2'))
  assert.equal(reused.asset, sound.asset)
  const lib = new Library({ dir: s.dir, id: s.p.id, notify() {} })
  t.after(() => lib.close())
  await lib.restore()
  const layers = resolveLayers(options, lib.snapshot().assets, 25, 25)
  const plan = { spans: [{ from: 0, to: 25, at: 0 }], frames: 25, rate: '25/1', layers }
  const meta = { width: 160, height: 90, fps: 25, audio: false }
  const mix = layerGraph(filters(plan, meta), plan, meta, lib)
  await encode([
    ...inputFlags,
    '-i',
    src,
    ...mix.args,
    '-filter_complex',
    mix.graph,
    '-map',
    mix.video,
    '-map',
    mix.audio,
    '-f',
    'null',
    '-',
  ])
})

test('常规素材和主轨原样返回，缺少原声或素材库已变化时不写入', async (t) => {
  const s = await fixture(t)
  for (const op of [operation('main', 'v1'), operation('other-v1', 'v2'), { type: 'trim' }])
    assert.equal(await prepareInsertAsset(s, op), op)
  s.p.assets[0].audio = false
  await assert.rejects(prepareInsertAsset(s, operation('main', 'a2')), /不含音频/)
  const concurrent = { ...s.library, selection: null }
  await atomicJson(join(s.dir, 'library.json'), concurrent)
  await assert.rejects(prepareInsertAsset(s, operation('main', 'v2')), /素材库已变化/)
  assert.deepEqual(await readJSON(join(s.dir, 'library.json')), concurrent)
  assert.deepEqual(await readdir(join(s.dir, 'media')), [])
  assert.ok(!(await readdir(s.dir)).some((name) => name.startsWith('.insert-')))
})

test('同时导入不会覆盖另一份素材库，刷新后重试保留两个素材', async (t) => {
  const s = await fixture(t)
  const ops = [operation('main', 'v2'), operation('score', 'a2')]
  const results = await Promise.allSettled(
    ops.map((op) => prepareInsertAsset({ ...s, p: structuredClone(s.p) }, op))
  )
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1)
  s.library = await readJSON(join(s.dir, 'library.json'))
  assert.equal(s.library.items.length, 1)
  await prepareInsertAsset(s, ops[results.findIndex((r) => r.status === 'rejected')])
  assert.deepEqual(s.library.items.map((i) => i.insertSource).sort(), ['main', 'score'])
})
