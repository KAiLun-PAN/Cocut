import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID, createHash } from 'node:crypto'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdir, mkdtemp, readFile, writeFile, readdir, stat, rm, cp } from 'node:fs/promises'
import { plan } from '../../lib/edit.js'
import { editSchema } from '../../lib/options.js'
import { studioFocus, studio } from '../studio.js'
import { submitManual, commitStudio, studioStatus } from '../writeback.js'

const read = async (file) => JSON.parse(await readFile(file, 'utf8'))
const write = (file, body) => writeFile(file, JSON.stringify(body))
async function fixture(t) {
  const tmp = await mkdtemp(join(tmpdir(), 'cocut-light-save-'))
  const project = randomUUID(),
    dir = join(tmp, '.cocut', project)
  const env = { COCUT_STUDIO_PROJECT: dir, COCUT_STUDIO_CACHE: join(tmp, 'cache') }
  const old = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]))
  Object.assign(process.env, env)
  t.after(async () => {
    for (const [k, v] of Object.entries(old)) {
      if (v == null) delete process.env[k]
      else process.env[k] = v
    }
    await rm(tmp, { recursive: true, force: true })
  })
  const v1 = join(dir, 'v1'),
    path = join(tmp, 'source.mp4')
  const layer = randomUUID()
  await mkdir(v1, { recursive: true })
  await writeFile(path, 'source')
  const meta = { fps: 25, rate: '25/1', duration: 6, frames: 150, width: 320, height: 180 }
  const manifest = {
    version: 1,
    name: '轻量保存',
    path,
    size: 6,
    mtime: (await stat(path)).mtimeMs,
    custom: { keep: true },
  }
  const analysis = {
    meta,
    cues: [
      { id: 1, start: 0.2, end: 0.6, text: '原句' },
      { id: 2, start: 1.2, end: 1.6, text: '后句' },
    ],
    thumbs: [],
    retakes: [],
    audio: { quiet: [], wave: [] },
  }
  const layerFolder = join(dir, 'media', layer)
  await mkdir(layerFolder, { recursive: true })
  const video = join(layerFolder, 'v2.mp4')
  await writeFile(video, 'overlay')
  const asset = {
    id: layer,
    name: '叠加',
    revision: 3,
    duration: 1,
    kind: 'video',
    revisions: [{ revision: 2, duration: 3, kind: 'video', path: video }],
  }
  const options = {
    mode: 'manual',
    style: 'captions',
    layers: [
      {
        id: 'overlay',
        asset: layer,
        track: 'v2',
        revision: 2,
        at: 10,
        from: 3,
        frames: 48,
      },
    ],
  }
  await write(join(dir, 'project.json'), manifest)
  await write(join(dir, 'analysis.json'), analysis)
  await write(join(dir, 'library.json'), { items: [asset] })
  await write(join(v1, 'edit.json'), plan(analysis, options))
  await write(join(v1, 'options.json'), options)
  await write(join(v1, 'verification.json'), { video: meta })
  // Intentionally not decodable. The draft path must never invoke an encoder.
  await writeFile(join(v1, 'cut.mp4'), 'prior verified output')
  async function select(id, version = 1) {
    const selected = await studioFocus({ project, revision: version, picks: { [id]: null } })
    return { project, version, selectionId: selected.selectionId }
  }
  return { select, project, dir, path, analysis, options, manifest }
}

test('并发移动只能提交一次，原片与成片不变，保留扩展字段和历史素材版本', async (t) => {
  const { select, dir, manifest } = await fixture(t)
  const args = { ...(await select('caption-0')), gesture: { type: 'move', at: 8 } }
  const results = await Promise.allSettled([submitManual(args), submitManual(args)])
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1)
  assert.equal(results.find((r) => r.status === 'fulfilled').value.version, 2)
  assert.deepEqual(await read(join(dir, 'project.json')), {
    ...manifest,
    version: 2,
    draft: true,
    baseVersion: 1,
  })
  assert.deepEqual((await readdir(join(dir, 'v2'))).sort(), ['change.json', 'edit.json', 'options.json'])
  const edit = await read(join(dir, 'v2', 'edit.json'))
  assert.equal(edit.layers[0].revision, 2)
  assert.equal(edit.captions[0].start, 0.32)
  assert.equal(edit.captions[0].end, 0.72)
  assert.equal((await read(join(dir, 'v1', 'edit.json'))).captions[0].start, 0.2)
  assert.equal(await readFile(join(dir, 'v1', 'cut.mp4'), 'utf8'), 'prior verified output')
  assert.ok(!(await readdir(dir)).some((n) => n.startsWith('.draft-')))
})

test('过期选区、原片变化和已有版本均拒绝写入，不覆盖另一位编辑的内容', async (t) => {
  const { select, dir, path, manifest } = await fixture(t)
  const old = await select('caption-0')
  const current = await select('caption-1')
  await assert.rejects(submitManual({ ...old, gesture: { type: 'remove' } }), /选区/)
  const target = join(dir, 'v2')
  await mkdir(target)
  await writeFile(join(target, 'existing'), 'other')
  const args = { ...current, gesture: { type: 'move', at: 37 } }
  await assert.rejects(submitManual(args), /工程/)
  assert.deepEqual(await readdir(target), ['existing'])
  assert.equal(await readFile(join(target, 'existing'), 'utf8'), 'other')
  await writeFile(path, 'replaced')
  await assert.rejects(submitManual(args), /原片/)
  assert.deepEqual(await read(join(dir, 'project.json')), manifest)
})

test('旧版仅缓存的 AI 修改可轻量撤销，基准指向最后一次已渲染版本', async (t) => {
  const { project, dir, options, analysis, manifest } = await fixture(t)
  const v2 = join(dir, 'v2')
  await cp(join(dir, 'v1'), v2, { recursive: true })
  const published = { ...options, edits: { 1: 'AI 曾修改' } }
  await write(join(v2, 'edit.json'), plan(analysis, published))
  await write(join(v2, 'options.json'), published)
  await write(join(dir, 'project.json'), { ...manifest, version: 2 })
  const { cache } = await studio()
  await mkdir(cache, { recursive: true })
  await write(join(cache, 'change.json'), {
    project,
    version: 2,
    previous: 1,
    author: 'ai',
    changed: ['caption-0'],
    at: 5,
    fingerprint: createHash('sha256')
      .update(JSON.stringify(editSchema.parse(published)))
      .digest('hex'),
  })
  assert.equal((await studioStatus(project)).undo, true)
  const result = await commitStudio({ project, version: 2 }, 'undo')
  assert.equal(result.author, 'ai')
  assert.equal(result.version, 3)
  assert.equal(result.baseVersion, 2)
  assert.equal(result.direction, 'undo')
  assert.equal(result.status, 'ready')
  assert.equal((await read(join(dir, 'v3', 'edit.json'))).captions[0].text, '原句')
})
