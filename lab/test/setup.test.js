import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, readdir, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { encode } from '../../lib/media.js'

test('干净安装生成真实可编辑样例，重复设置保留人工修改，绑定无效工程时不覆盖', async (t) => {
  const tmp = await realpath(await mkdtemp(join(tmpdir(), 'cocut-setup-')))
  const folder = join(tmp, '样片 demo')
  const home = join(tmp, 'private')
  const env = {
    COCUT_LAB_HOME: home,
    COCUT_STUDIO_CACHE: join(tmp, 'cache'),
    COCUT_STUDIO_PROJECT: undefined,
    COCUT_LAB: undefined,
  }
  const old = {}
  for (const [k, v] of Object.entries(env)) {
    old[k] = process.env[k]
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
  t.after(async () => {
    for (const [k, v] of Object.entries(old)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
    await rm(tmp, { force: true, recursive: true, maxRetries: 3 })
  })
  const cli = fileURLToPath(new URL('../setup.js', import.meta.url))
  const run = async (...args) =>
    JSON.parse(
      (
        await promisify(execFile)(process.execPath, [cli, ...args], {
          cwd: tmp,
          env: { ...process.env, HOME: tmp, USERPROFILE: tmp },
        })
      ).stdout
    )

  const created = await run('--demo', '--dir', folder)
  assert.equal(created.created, true)
  assert.equal(created.version, 1)
  assert.equal(created.demo, true)
  assert.equal(dirname(dirname(dirname(created.directory))), folder)
  const { studio, studioFocus } = await import('../studio.js')
  const { studio: open } = await import('../../lib/studio.js')
  const { publish } = await import('../../lib/project.js')
  const { submitManual, commitStudio, studioStatus } = await import('../writeback.js')
  const { dir, p, state } = await studio()
  assert.equal(dir, created.directory)
  // The film stays in parts: seven questions, seven answers, each with its
  // own title, and every sound on its own.
  const on = (track) => p.clips.filter((c) => c.track === track)
  assert.deepEqual(p.tracks.map((t) => t.id).sort(), ['a2', 'a3', 'v1', 'v2'])
  assert.deepEqual([p.frames, on('v1').length, on('v2').length, on('a2').length], [1200, 14, 14, 1])
  assert.ok(on('a3').length >= 30)
  assert.ok(state.replay.some((e) => e.clip === on('v2')[0].id))
  assert.match(p.edit.liteScene, /kailoo\.net\/cocut/)
  assert.doesNotMatch(p.edit.liteScene, /即将上线/)
  const level = async () => (await studio()).p.clips.find((c) => c.id === 'music').gain
  const source = join(dirname(dirname(dir)), 'CoCut-七问七答.mp4')
  const original = await readFile(source)
  const app = await open({
    root: dirname(dir),
    mediaRoot: dirname(dirname(dir)),
    resume: p.id,
    producer: true,
  })
  try {
    await app.active.done
    assert.equal(app.active.status, 'ready', app.active.error)
    const id = 'music'
    const s = await studioFocus({ project: p.id, revision: p.version, picks: { [id]: null } })
    const saved = await submitManual({
      project: p.id,
      version: p.version,
      selectionId: s.selectionId,
      edits: [{ id, values: { gain: 0.8 } }],
    })
    assert.equal(saved.targetVersion, 2)
    assert.equal(saved.status, 'ready')
    assert.equal(saved.version, 2)
    assert.equal(saved.baseVersion, 1)
    assert.equal(app.active.p.version, 1)
    assert.equal(app.active.status, 'ready', app.active.error)
    assert.deepEqual((await readdir(join(dir, 'v2'))).sort(), ['change.json', 'edit.json', 'options.json'])
    assert.equal(await level(), 0.8)
    // The background Studio still has v1 open. The agent must read the
    // human's v2 and preserve its edits, regardless of that process.
    const selected = await studioFocus({ project: p.id, revision: 2, picks: { [id]: null } })
    const edits = [{ id, values: { gain: 0.6 } }]
    await assert.rejects(
      commitStudio({ project: p.id, version: 1, selectionId: s.selectionId, edits }),
      /版本/
    )
    const ai = await commitStudio({ project: p.id, version: 2, selectionId: selected.selectionId, edits })
    assert.equal(ai.version, 3)
    assert.equal(ai.author, 'ai')
    assert.equal(ai.status, 'ready')
    const current = await studioStatus(p.id)
    assert.equal(current.version, 3)
    assert.equal(current.draft, true)
    assert.equal(current.baseVersion, 1)
    assert.equal(current.undo, true)
    assert.deepEqual(current.changed, [id])
    assert.equal(await level(), 0.6)
    assert.equal(app.active.p.version, 1)
    await assert.rejects(publish(app.active.p, app.active.p.options), /已有同名版本/)
    assert.equal((await studioStatus()).version, 3)
    const { startExport, studioProgress, download } = await import('../export.js')
    await assert.rejects(startExport({ project: p.id, version: 2 }), /版本/)
    const job = await startExport({ project: p.id, version: 3 })
    assert.equal(job.status, 'exporting')
    await assert.rejects(startExport({ project: p.id, version: 3 }), /已有导出任务/)
    // Editing can continue during a render, including undo and redo.
    const back = await commitStudio({ project: p.id, version: 3 }, 'undo')
    assert.equal(back.author, 'ai')
    assert.equal(back.direction, 'undo')
    assert.equal(await level(), 0.8)
    assert.equal((await studioStatus()).redo, true)
    const redo = await commitStudio({ project: p.id, version: 4 }, 'redo')
    assert.equal(redo.version, 5)
    assert.equal(redo.baseVersion, 1)
    assert.equal(await level(), 0.6)
    let state = await studioProgress(p.id)
    const deadline = Date.now() + 240000
    while (state.export.status === 'exporting' && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 100))
      state = await studioProgress(p.id)
    }
    assert.equal(state.version, 5)
    assert.equal(state.export.status, 'complete', state.export.error)
    assert.equal(state.export.version, 3)
    assert.equal(state.export.progress, 100)
    assert.equal(await download(await studio(), job.id), state.export.path)
    assert.ok((await readFile(state.export.path)).length > 1000)
    await assert.rejects(download(await studio(), 'wrong-id'), /不可用/)
    // A second format of the same cut keeps the first one findable.
    assert.equal(state.exports, undefined)
    const second = await startExport({ project: p.id, version: 5, format: 'mp3' })
    let after = await studioProgress(p.id)
    while (after.export.status === 'exporting' && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 100))
      after = await studioProgress(p.id)
    }
    assert.equal(after.export.status, 'complete', after.export.error)
    assert.deepEqual([after.export.id, after.export.delivery.format], [second.id, 'mp3'])
    assert.deepEqual(
      after.exports.map((item) => [item.id, item.path, item.delivery.format]),
      [[job.id, state.export.path, 'mp4']]
    )
    assert.ok((await readFile(after.export.path)).length > 1000)
    for (let version = 2; version <= 5; version++)
      assert.deepEqual((await readdir(join(dir, 'v' + version))).sort(), [
        'change.json',
        'edit.json',
        'options.json',
      ])
  } finally {
    app.close()
  }

  const reused = { ...created, version: 5, created: false }
  assert.deepEqual(await run(), reused)
  assert.deepEqual(await run('--dir', folder), reused)
  assert.deepEqual(await run('--project', dir), reused)
  await assert.rejects(run('--demo', '--project', dir))
  await assert.rejects(run(join(tmp, 'missing')))
  assert.deepEqual(await run(), reused)
  assert.ok(original.equals(await readFile(source)))
})

test('默认工程标明是示例，对话里的本地视频打开自己的工程', async (t) => {
  const tmp = await realpath(await mkdtemp(join(tmpdir(), 'cocut-sample-')))
  const env = {
    PATH: process.env.PATH,
    HOME: tmp,
    COCUT_LAB_HOME: join(tmp, 'state'),
    COCUT_STUDIO_CACHE: join(tmp, 'cache'),
  }
  const client = new Client({ name: 'sample-test', version: '1.0' })
  t.after(async () => {
    await client.close()
    await rm(tmp, { force: true, recursive: true, maxRetries: 3 })
  })
  const lab = (file) => fileURLToPath(new URL('../' + file, import.meta.url))
  const made = JSON.parse(
    (await promisify(execFile)(process.execPath, [lab('setup.js')], { cwd: tmp, env })).stdout
  )
  await client.connect(
    new StdioClientTransport({ command: process.execPath, args: [lab('mcp.js'), '--app'], env })
  )
  assert.match(client.getInstructions(), /Only when the conversation has no video/)
  const link = async (args) => {
    const r = await client.callTool({ name: 'cocut_lab_link', arguments: args })
    assert.ok(!r.isError, r.content[0].text)
    return r.structuredContent
  }
  const sample = await link({})
  assert.deepEqual([sample.project, sample.sample], [made.project, true])
  assert.match(sample.note, /its path/)
  const own = join(tmp, 'mine.mp4')
  await encode(['-f', 'lavfi', '-i', 'testsrc2=s=160x96:r=24', '-t', 1, '-pix_fmt', 'yuv420p', own])
  const mine = await link({ path: own })
  assert.notEqual(mine.project, made.project)
  assert.equal(mine.sample, undefined)
})
