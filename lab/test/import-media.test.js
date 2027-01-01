import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { plan } from '../../lib/edit.js'
import { encode } from '../../lib/media.js'
import { studio, studioScope } from '../studio.js'
import { submitManual } from '../writeback.js'
import { uploadStudioMedia } from '../import-media.js'
import { bindMediaDrop } from '../web/drop-media.js'

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'cocut-bin-test-'))
  const project = randomUUID(),
    dir = join(root, '.cocut', project)
  const cache = process.env.COCUT_STUDIO_CACHE
  process.env.COCUT_STUDIO_CACHE = join(root, 'cache')
  t.after(async () => {
    if (cache == null) delete process.env.COCUT_STUDIO_CACHE
    else process.env.COCUT_STUDIO_CACHE = cache
    await rm(root, { recursive: true, force: true })
  })
  const path = join(root, 'source.mp4')
  await mkdir(join(dir, 'v1'), { recursive: true })
  const analysis = {
    meta: { width: 160, height: 90, frames: 50, fps: 25, rate: '25/1', duration: 2 },
    audio: { quiet: [], wave: [] },
    thumbs: [],
    retakes: [],
    cues: [],
  }
  const options = {
    mode: 'manual',
    style: 'captions',
    music: 'off',
    primary: [{ id: 'a', from: 0, to: 50 }],
  }
  const json = (file, value) => writeFile(join(dir, file), JSON.stringify(value))
  await writeFile(path, 'source')
  await writeFile(join(dir, 'v1/cut.mp4'), 'render')
  await json('analysis.json', analysis)
  await json('library.json', { items: [], selection: { asset: 'main' } })
  await json('v1/options.json', options)
  await json('v1/edit.json', plan(analysis, options))
  await json('v1/verification.json', { video: analysis.meta })
  await json('project.json', { name: '试剪', version: 1, path, size: (await stat(path)).size })
  return { project, dir, root }
}

test('拖入图片、音频、视频仅更新素材库，再拖到时间线时保留真实素材版本', async (t) => {
  const { project, dir, root } = await fixture(t)
  await encode([
    '-f',
    'lavfi',
    '-i',
    'color=c=green:s=160x90:r=25:d=1',
    '-frames:v',
    '1',
    join(root, '背景.png'),
    '-c:v',
    'libx264',
    join(root, '镜头.mp4'),
  ])
  await encode(['-f', 'lavfi', '-i', 'sine=frequency=600:duration=1', join(root, '提示音.wav')])
  const client = new Client({ name: 'cocut-drop-test', version: '1' })
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ['lab/mcp.js', '--app'],
      env: { COCUT_LAB_HOME: root, COCUT_STUDIO_PROJECT: dir, COCUT_STUDIO_CACHE: join(root, 'cache') },
    })
  )
  t.after(() => client.close())
  const send = async (body) => {
    const r = await client.callTool({
      name: 'cocut_lab_editor',
      arguments: { route: 'studio-upload', body },
    })
    if (r.isError) throw Error(r.content[0].text)
    return JSON.parse(r.content[0].text)
  }
  await studioScope.run(dir, async () => {
    const { p: before } = await studio()
    const edits = []
    for (const [name, kind, track] of [
      ['背景.png', 'image', 'v2'],
      ['提示音.wav', 'audio', 'a2'],
      ['镜头.mp4', 'video', 'v3'],
    ]) {
      const bytes = await readFile(join(root, name))
      const start = await send({
        project,
        name,
        at: 0,
        done: false,
        data: bytes.subarray(0, 19).toString('base64'),
      })
      const body = {
        project,
        name,
        token: start.token,
        at: 19,
        done: true,
        data: bytes.subarray(19).toString('base64'),
      }
      await assert.rejects(send({ ...body, at: 20 }), /重新导入/)
      await assert.rejects(send({ ...body, project: randomUUID() }), /重新导入/)
      const item = await send(body)
      await assert.rejects(send(body), /重新导入/)
      const { p, files, library } = await studio()
      const asset = p.assets.find((a) => a.id === item.id)
      assert.deepEqual(item, { name, kind, id: asset.id })
      assert.equal(asset.kind, kind)
      assert.equal(asset.insertSource, undefined)
      assert.equal(asset.revision, 1)
      assert.equal(asset.name, name)
      assert.ok(files.has(asset.poster))
      if (kind === 'audio') assert.ok(asset.wave?.packed)
      assert.deepEqual(await readFile(files.get(asset.file).src), bytes)
      assert.deepEqual(library.selection, { asset: 'main' })
      assert.deepEqual(p.clips, before.clips)
      assert.equal(p.version, 1)
      edits.push({ type: 'insert', asset: asset.id, track, at: 3, from: 0, frames: 10 })
    }
    for (const [i, gesture] of edits.entries()) {
      const r = await submitManual({ project, version: i + 1, gesture })
      assert.equal((await studio()).p.clips.find((c) => c.id === r.inserted).asset, gesture.asset)
    }
  })
})

test('拒绝跨工程、伪造文件名、损坏媒体，库和时间线无半成品', async (t) => {
  const { dir, project } = await fixture(t)
  await studioScope.run(dir, async () => {
    const b = { project, name: 'photo.png', at: 0, done: true, data: 'AQID' }
    for (const invalid of [
      { project: randomUUID() },
      { name: '../a.png' },
      { name: 'data.svg' },
      { name: 'dir\\audio.mp3' },
      { data: '%%%=' },
      { path: '/tmp/local.mp4' },
      {},
    ]) {
      await assert.rejects(uploadStudioMedia({ ...b, ...invalid }))
    }
    assert.deepEqual((await studio()).library.items, [])
    assert.equal((await studio()).p.version, 1)
    assert.ok(!(await readdir(dir)).some((name) => name.startsWith('.insert-')))
  })
})

test('外部文件拖入展开素材，内部拖动保持原事件', async (t) => {
  const events = {},
    calls = [],
    notices = []
  const doc = globalThis.document,
    reader = globalThis.FileReader
  t.after(() => {
    if (doc === undefined) delete globalThis.document
    else globalThis.document = doc
    if (reader === undefined) delete globalThis.FileReader
    else globalThis.FileReader = reader
  })
  globalThis.document = {
    body: { classList: { add() {}, remove() {} } },
    addEventListener: (event, fn) => (events[event] = fn),
    getElementById: () => null,
  }
  globalThis.FileReader = class {
    async readAsDataURL(blob) {
      this.result = 'data:;base64,' + Buffer.from(await blob.arrayBuffer()).toString('base64')
      this.onload()
    }
  }
  const project = { studio: true, id: randomUUID() }
  const addMediaFiles = bindMediaDrop({
    project: () => project,
    api: async (route, body) => {
      calls.push([route, body.project, body.at, body.done, body.token])
      return { token: 'tok' }
    },
    load: () => calls.push('load'),
    toast: (s) => notices.push(s),
    reveal: () => calls.push('reveal'),
  })
  await events.drop({ dataTransfer: { types: ['text/plain'] }, preventDefault: () => assert.fail() })
  assert.deepEqual(calls, [])
  const file = new File([new Uint8Array(201000)], 'example.mp4')
  await events.drop({ dataTransfer: { types: ['Files'], files: [file] }, preventDefault() {} })
  assert.deepEqual(calls, [
    ['studio-upload', project.id, 0, false, undefined],
    ['studio-upload', project.id, 196608, true, 'tok'],
    'load',
    'reveal',
  ])
  assert.match(notices.at(-1), /已导入/)
  const drag = calls.splice(0)
  await addMediaFiles([file])
  assert.deepEqual(calls, drag)
})
