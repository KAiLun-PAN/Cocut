import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { selection, restoreSelection } from '../web/core.js'
import { studioFocus, studioSelection, studio } from '../studio.js'

function fixture() {
  return {
    id: 'frame-test',
    revision: 7,
    frames: 70,
    rate: '30000/1001',
    tracks: [
      { id: 'main', name: '主视频' },
      { id: 'sub', name: '字幕', locked: true },
      { id: 'muted', name: '隐藏', hidden: true },
    ],
    assets: [{ id: 'shot', kind: 'video', file: 'take.mp4', revision: 9 }],
    clips: [
      { id: 'first', type: 'video', track: 'main', at: 0, from: 50, frames: 30, asset: 'shot' },
      { id: 'second', type: 'video', track: 'main', at: 30, from: 180, frames: 30, asset: 'shot' },
      { id: 'line', type: 'caption', track: 'sub', at: 30, from: 0, frames: 16, text: '下一句' },
      { id: 'hidden', type: 'text', track: 'muted', at: 0, from: 0, frames: 70 },
    ],
  }
}
test('帧引用按项目帧率求值，剪点只选右侧，保留字幕源帧及锁定状态', () => {
  const p = fixture()
  const s = selection(p, { first: null, hidden: null }, 30)
  assert.deepEqual(s.frame, { at: 30, endExclusive: 31, time: '00:01.001' })
  assert.deepEqual(
    s.items.map((i) => [i.clip, i.frames, i.timeline.start, i.timeline.endExclusive, i.source.start]),
    [
      ['second', 1, 30, 31, 180],
      ['line', 1, 30, 31, 180],
    ]
  )
  assert.equal(s.items[1].locked, true)
  assert.equal(selection(p, undefined, 0).items[0].clip, 'first')
  assert.deepEqual(selection(p, undefined, 69).items, [])
  assert.equal(selection(p, { line: null }).frame, undefined)
  for (const bad of [null, 1.1, -1, 70, '1', NaN, Infinity])
    assert.throws(() => selection(p, {}, bad), /帧号/)
})
test('恢复引用时校验帧信息、可见片段全集、版本以及有效期', () => {
  const p = fixture()
  const saved = { ...selection(p, undefined, 30), selectionId: randomUUID(), updated: Date.now() }
  assert.equal(restoreSelection(p, saved), saved)
  for (const bad of [
    { revision: 8 },
    { updated: Date.now() - 900001 },
    { frame: { ...saved.frame, time: 'wrong' } },
    { frame: null },
    { items: [] },
  ])
    assert.equal(restoreSelection(p, { ...saved, ...bad }), undefined)
  p.tracks[2].hidden = false
  assert.equal(restoreSelection(p, saved), undefined)
})
test('Lab 重启后恢复单帧，空帧和普通框选各有独立身份，旧版本失效', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'cocut-frame-lab-'))
  let child
  async function stop() {
    if (child?.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit')
      child.kill()
      await exited
    }
  }
  t.after(async () => {
    await stop()
    await rm(dir, { recursive: true, force: true })
  })
  await writeFile(join(dir, 'start.json'), JSON.stringify(fixture()))
  let url
  async function launch() {
    await stop()
    child = spawn(process.execPath, [join(import.meta.dirname, '../server.js'), dir], {
      stdio: ['ignore', 'pipe', 'inherit'],
    })
    await once(child.stdout, 'data')
    url = await readFile(join(dir, 'endpoint'), 'utf8')
  }
  const call = async (body) => {
    const res = await fetch(
      url + (body ? 'action' : 'selection'),
      body
        ? {
            method: 'POST',
            headers: { 'X-Cocut': '1' },
            body: JSON.stringify({ action: 'focus', revision: 7, ...body }),
          }
        : {}
    )
    const data = await res.json()
    if (!res.ok) throw Error(data.error)
    return data
  }
  await launch()
  const frame = await call({ frame: 30 })
  assert.equal((await call({ frame: 30, picks: { first: null } })).selectionId, frame.selectionId)
  await launch()
  assert.deepEqual((await call()).frame, frame.frame)
  await assert.rejects(call({ frame: 70 }), /帧号/)
  await assert.rejects(call({ frame: 7, project: 'another' }), /工程/)
  assert.equal((await call()).selectionId, frame.selectionId)
  assert.notEqual(
    (await call({ picks: { second: [30, 31], line: [30, 31] } })).selectionId,
    frame.selectionId
  )
  const region = { x: 0.2, y: 0.1, width: 0.4, height: 0.5 }
  const whole = await call({ frame: 30 })
  const crop = await call({ frame: 30, region })
  assert.notEqual(crop.selectionId, whole.selectionId)
  assert.equal((await call({ frame: 30, region })).selectionId, crop.selectionId)
  await launch()
  assert.deepEqual((await call()).frame, crop.frame)
  await assert.rejects(call({ frame: 30, region: { ...region, x: 0.9 } }), /画面/)
  assert.equal((await call()).selectionId, crop.selectionId)
  assert.notEqual((await call({ frame: 30 })).selectionId, crop.selectionId)
  const empty = await call({ frame: 66 })
  assert.deepEqual(empty.items, [])
  assert.notEqual((await call({ frame: 67 })).selectionId, empty.selectionId)
  await launch()
  assert.equal((await call()).frame.at, 67)
  await call({ action: 'apply', ops: [{ action: 'remove', id: 'first' }] })
  await launch()
  assert.deepEqual(await call(), { items: [] })
})
test('Studio 独立测试工程保留单帧源坐标，拒绝同版本损坏的缓存', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'cocut-frame-studio-'))
  const project = randomUUID(),
    path = join(dir, '.cocut', project)
  const env = { COCUT_STUDIO_PROJECT: path, COCUT_STUDIO_CACHE: join(dir, 'cache') }
  const previous = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]))
  Object.assign(process.env, env)
  t.after(async () => {
    for (const [k, v] of Object.entries(previous)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
    await rm(dir, { recursive: true, force: true })
  })
  await mkdir(join(path, 'v1'), { recursive: true })
  const put = (file, value) => writeFile(join(path, file), JSON.stringify(value))
  const meta = { frames: 60, rate: '30/1', width: 320, height: 180 }
  await put('v1/edit.json', {
    ...meta,
    spans: [{ from: 40, to: 100, at: 0 }],
    captions: [{ id: 22, start: 0, end: 2, text: '引用' }],
  })
  await put('analysis.json', { meta: { ...meta, frames: 100 } })
  await put('v1/verification.json', { video: meta })
  await put('library.json', { items: [] })
  await put('project.json', { name: '测试', version: 1, path: join(dir, 'original.mp4'), size: 5 })
  await writeFile(join(dir, 'original.mp4'), 'video')
  await writeFile(join(path, 'v1/cut.mp4'), 'render')
  const s = await studioFocus({ project, revision: 1, frame: 0 })
  assert.deepEqual(
    s.items.map((i) => i.source.start),
    [40, 40]
  )
  assert.deepEqual((await studioSelection()).frame, { at: 0, time: '00:00.000', endExclusive: 1 })
  await assert.rejects(studioFocus({ project, revision: 1, frame: -1 }), /帧号/)
  assert.equal((await studioSelection()).selectionId, s.selectionId)
  const { cache } = await studio()
  await writeFile(join(cache, 'selection.json'), JSON.stringify({ ...s, items: s.items.slice(0, 1) }))
  assert.deepEqual((await studioSelection()).items, [])
})
