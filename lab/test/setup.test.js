import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'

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
  const { submitManual } = await import('../writeback.js')
  const { dir, p, state } = await studio()
  assert.equal(dir, created.directory)
  const captions = p.clips.filter((c) => c.track === 'sub')
  assert.ok(captions.length >= 2)
  assert.deepEqual(p.tracks.map((t) => t.id).sort(), ['a2', 'a3', 'sub', 'v1', 'v2'])
  assert.ok(state.replay.some((e) => e.clip === captions[0].id))
  const source = join(dirname(dirname(dir)), 'first-light.mp4')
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
    const id = captions[1].id
    const s = await studioFocus({ project: p.id, revision: p.version, picks: { [id]: null } })
    const saved = await submitManual({
      project: p.id,
      version: p.version,
      selectionId: s.selectionId,
      edits: [{ id, values: { text: '先看远方。', x: 0.43, y: 0.74, all: true } }],
    })
    assert.equal(saved.targetVersion, 2)
    await app.active.done
    assert.equal(app.active.status, 'ready', app.active.error)
    const next = (await studio()).p.clips.filter((c) => c.track === 'sub')
    assert.equal(next[1].text, '先看远方。')
    assert.ok(next.every((c) => c.x === 0.43 && c.y === 0.74))
  } finally {
    app.close()
  }

  const reused = { ...created, version: 2, created: false }
  assert.deepEqual(await run(), reused)
  assert.deepEqual(await run('--dir', folder), reused)
  assert.deepEqual(await run('--project', dir), reused)
  await assert.rejects(run('--demo', '--project', dir))
  await assert.rejects(run(join(tmp, 'missing')))
  assert.deepEqual(await run(), reused)
  assert.ok(original.equals(await readFile(source)))
})
