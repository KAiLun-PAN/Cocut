import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, writeFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { plan } from '../../lib/edit.js'
import { score } from '../../lib/score.js'
import { editSchema } from '../../lib/options.js'
import { defaultTrackOrder, trackOrder, reorderTracks } from '../../lib/track-order.js'
import { studio, studioFocus, studioSelection } from '../studio.js'
import { commitStudio, studioStatus, submitManual } from '../writeback.js'

const initial = ['sub', 'title', 'v2', 'v1', 'a3']
const order = ['a3', 'v1', 'title', 'v2', 'sub']
const complete = ['a3', 'v1', 'v3', 'title', 'v2', 'a2', 'sub', 'score', 'camera', 'sfx']
const read = async (file) => JSON.parse(await readFile(file, 'utf8'))
const shown = (ctx) => ctx.p.tracks.map((t) => t.id)
async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'cocut-order-'))
  const project = randomUUID()
  const dir = join(root, '.cocut', project)
  const env = { COCUT_STUDIO_PROJECT: dir, COCUT_STUDIO_CACHE: join(root, 'cache') }
  const old = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]))
  Object.assign(process.env, env)
  t.after(async () => {
    for (const [k, v] of Object.entries(old)) {
      if (v == null) delete process.env[k]
      else process.env[k] = v
    }
    await rm(root, { recursive: true, force: true })
  })
  const analysis = {
    meta: { fps: 25, rate: '25/1', frames: 150, duration: 6, width: 320, height: 180 },
    audio: { quiet: [], wave: [] },
    retakes: [],
    thumbs: [],
    cues: [
      { id: 1, start: 0.2, end: 1.6, text: '第一句' },
      { id: 2, start: 3, end: 4, text: '第二句' },
    ],
  }
  const items = []
  for (const [kind, ext] of [
    ['video', 'mp4'],
    ['audio', 'wav'],
  ]) {
    const id = randomUUID()
    const folder = join(dir, 'media', id),
      path = join(folder, 'v1.' + ext)
    await mkdir(folder, { recursive: true })
    const audio = kind === 'audio'
    await writeFile(path, audio ? score(1) : 'overlay')
    items.push({ name: kind, id, kind, audio, path, revision: 1, duration: 1 })
  }
  const options = {
    mode: 'manual',
    style: 'studio',
    art: [{ cue: 1, kind: 'label', title: '说明' }],
    camera: 'fixed',
    sfx: false,
    music: 'off',
    captionPosition: { x: 0.38, y: 0.65 },
    layers: [
      {
        id: 'graphic',
        asset: items[0].id,
        revision: 1,
        track: 'v2',
        at: 8,
        from: 2,
        frames: 18,
        opacity: 0.6,
      },
      {
        id: 'voice',
        asset: items[1].id,
        revision: 1,
        track: 'a3',
        at: 70,
        from: 0,
        frames: 22,
        gain: 0.45,
      },
    ],
  }
  const path = join(root, 'source.mp4')
  await writeFile(path, 'source')
  await mkdir(join(dir, 'v1'))
  await writeFile(join(dir, 'v1', 'cut.mp4'), 'render')
  for (const [file, body] of Object.entries({
    'project.json': { name: '图层测试', version: 1, path, size: 6 },
    'analysis.json': analysis,
    'library.json': { items },
    'v1/verification.json': { video: analysis.meta },
    'v1/edit.json': plan(analysis, options),
    'v1/options.json': options,
  }))
    await writeFile(join(dir, file), JSON.stringify(body))
  return {
    project,
    dir,
    analysis,
    options,
    save: (ids, version = 1) =>
      submitManual({ project, version, gesture: { type: 'reorder', order: ids } }),
  }
}

test('完整排序覆盖画面与声音轨道，隐藏的槽位保留，旧工程默认字幕在图文之上', () => {
  assert.deepEqual(trackOrder(), ['sub', 'title', 'v3', 'v2', 'v1', 'a2', 'a3', 'score', 'camera', 'sfx'])
  const next = reorderTracks(undefined, order)
  assert.deepEqual(next, complete)
  assert.deepEqual(reorderTracks(next, initial), defaultTrackOrder)
  assert.deepEqual(reorderTracks(next, ['sub', 'a3']), [
    'sub',
    'v1',
    'v3',
    'title',
    'v2',
    'a2',
    'a3',
    'score',
    'camera',
    'sfx',
  ])
  for (const invalid of [initial, [], [...complete.slice(1), 'v1'], [...complete.slice(1), 'v4']]) {
    assert.throws(() => trackOrder(invalid))
    assert.throws(() => editSchema.parse({ trackOrder: invalid }))
  }
  assert.throws(() => reorderTracks(next, ['v1', 'v1']))
})

test('无选区整行换序仅更新层次，落盘后 AI 继承，手动与 AI 两步分别可撤销和重做', async (t) => {
  const { project, dir, analysis, options, save } = await fixture(t)
  const before = await studio()
  assert.deepEqual(shown(before), initial)
  assert.equal(before.edit.trackOrder, undefined)
  assert.equal((await studioSelection()).items.length, 0)
  const saved = await save(order)
  assert.deepEqual(saved.trackOrder, complete)
  assert.deepEqual(saved.changed, [])
  assert.equal(saved.at, undefined)
  assert.equal(saved.version, 2)
  assert.equal(saved.author, 'user')
  assert.equal(saved.status, 'ready')
  const current = await studio()
  assert.deepEqual(shown(current), order)
  assert.deepEqual(current.p.clips, before.p.clips)
  assert.deepEqual(current.edit, { ...before.edit, trackOrder: complete })
  assert.deepEqual(await read(join(dir, 'v2', 'options.json')), { ...options, trackOrder: complete })
  assert.deepEqual(await read(join(dir, 'v2', 'edit.json')), current.edit)
  assert.deepEqual((await readdir(join(dir, 'v2'))).sort(), ['change.json', 'edit.json', 'options.json'])
  assert.deepEqual((await studioStatus(project)).targets, [])
  assert.deepEqual(plan(analysis, { ...options, trackOrder: complete }).trackOrder, complete)
  const { selectionId } = await studioFocus({ project, revision: 2, picks: { 'caption-0': null } })
  await commitStudio({
    project,
    version: 2,
    selectionId,
    edits: [{ id: 'caption-0', values: { text: '修改字幕' } }],
  })
  assert.deepEqual(shown(await studio()), order)
  assert.equal((await studio()).edit.captions[0].text, '修改字幕')
  const undoAI = await commitStudio({ project, version: 3 }, 'undo')
  assert.equal(undoAI.author, 'ai')
  assert.deepEqual((await studio()).edit, current.edit)
  const undoUser = await commitStudio({ project, version: 4 }, 'undo')
  assert.equal(undoUser.author, 'user')
  assert.deepEqual(undoUser.trackOrder, defaultTrackOrder)
  assert.deepEqual((await studio()).edit, before.edit)
  assert.deepEqual(shown(await studio()), initial)
  await commitStudio({ project, version: 5 }, 'redo')
  assert.deepEqual((await studio()).edit, current.edit)
  await commitStudio({ project, version: 6 }, 'redo')
  assert.equal((await studio()).edit.captions[0].text, '修改字幕')
  assert.deepEqual(shown(await studio()), order)
})

test('不能遗漏、重复或虚构轨道，旧版本不覆盖换序，较早的引用在新顺序上修改，后续插入恢复保留位置', async (t) => {
  const { project, save } = await fixture(t)
  const { selectionId } = await studioFocus({ project, revision: 1, picks: { graphic: null } })
  for (const ids of [
    initial,
    [],
    order.slice(1),
    [...order, 'a2'],
    ['v1', ...order.slice(1)],
    ['unknown', ...order.slice(1)],
  ]) {
    await assert.rejects(save(ids))
    assert.equal((await studio()).p.version, 1)
  }
  const results = await Promise.allSettled([save(order), save(order)])
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1)
  await assert.rejects(save(initial), /版本/)
  const edits = [{ id: 'graphic', values: { opacity: 0.9 } }]
  await assert.rejects(commitStudio({ project, version: 1, selectionId, edits }), /版本/)
  // A reference taken before the reorder still names the same clip. Its edit
  // builds on the reordered version, never on the one it was picked in.
  const order2 = shown(await studio())
  assert.equal((await commitStudio({ project, version: 2, selectionId, edits })).version, 3)
  assert.deepEqual(shown(await studio()), order2)
  const layer = (await studio()).p.clips.find((c) => c.id === 'graphic')
  await submitManual({
    project,
    version: 3,
    gesture: { type: 'insert', asset: layer.asset, track: 'v3', at: 22, from: 0, frames: 16 },
  })
  assert.deepEqual(shown(await studio()), ['a3', 'v1', 'v3', 'title', 'v2', 'sub'])
})
